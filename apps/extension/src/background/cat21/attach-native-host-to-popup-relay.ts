/**
 * Path 3 background entrypoint: listens on the NMH port. A mutating
 * cat21_* request that declares `mode: 'autonomous'` runs in the
 * background with no window (`runAutonomous`, the background's
 * `Cat21RpcService` and signer); any other mutating request is relayed
 * through the popup-side `Cat21RpcService`, where a person confirms it
 * before anything is signed.
 *
 * Wires the three Chrome-runtime callbacks `relayNmhMessageThroughPopup`
 * needs:
 *
 *   - `storage` → `chrome.storage.session` adapted to `SessionStorageLike`
 *   - `triggerPopupOpen` → Leather's `triggerRequestPopupWindowOpen`
 *     from `background/messaging/rpc-request-utils.ts`
 *   - `waitForPopupResult` → `subscribeToCat21Result` against
 *     `chrome.runtime.onMessage`
 *
 * For dispatch, the function validates the inbound message shape
 * with the mutating-envelope predicate below; a non-cat21_*
 * envelope is silently dropped (the MCP host answers read-only
 * queries on its own).
 *
 * Error reply: any throw from the relay bubbles up here and is
 * translated into a typed denied result over the NMH port so the
 * agent learns the call failed rather than hanging.
 */
import { type RouteUrls } from '@shared/route-urls';

import { subscribeToCat21Result } from './cat21-result-bus';
import { relayNmhMessageThroughPopup } from './nmh-popup-relay';
import { handleReadOnlyProbe, isReadOnlyProbeRequest } from './nmh-read-only-probes';
import { type SessionStorageLike } from './popup-bridge';
import type { Cat21Intent, Cat21RpcResult } from './types';

/**
 * The `chrome.runtime.Port` surface the attach needs. Production passes the
 * port `chrome.runtime.connectNative('space.cat21.wallet')` returns; specs pass
 * an in-memory fake that records `postMessage` and fires `onMessage`.
 */
interface NativeHostPortLike {
  postMessage(message: unknown): void;
  onMessage: { addListener(cb: (msg: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

/**
 * Inbound MCP-host envelope: the one predicate for a mutating cat21_*
 * request (mapping NMH-20).
 */
interface NmhMutatingRequest {
  type: 'cat21_mint' | 'cat21_transfer' | 'cat21_create_offer' | 'cat21_accept_offer' | 'cat21_buy';
  id: string;
  payload: Cat21Intent;
}

function isNmhMutatingRequest(msg: unknown): msg is NmhMutatingRequest {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  return (
    (m.type === 'cat21_mint' ||
      m.type === 'cat21_transfer' ||
      m.type === 'cat21_create_offer' ||
      m.type === 'cat21_accept_offer' ||
      m.type === 'cat21_buy') &&
    typeof m.id === 'string' &&
    typeof m.payload === 'object' &&
    m.payload !== null
  );
}

/**
 * Production wires:
 *
 *   - `storage`: thin adapter around `chrome.storage.session`
 *   - `triggerPopupOpen`: `triggerRequestPopupWindowOpen` (must
 *     match the type `(RouteUrls, URLSearchParams) => Promise<...>`
 *     since the relay only awaits the call, doesn't read the return)
 *   - `onMessage`: `chrome.runtime.onMessage` (the
 *     {addListener, removeListener} pair `subscribeToCat21Result`
 *     needs)
 */
/**
 * Read-only probe deps (iter 14): `list_cats` / `wallet_status` /
 * `cat21_ord_status` are answered inline by the background without
 * involving the popup. The handler is dependency-injected on these
 * three callbacks so specs drive the round-trip with in-memory
 * stand-ins; production wires:
 *
 *   - `listCatsAtActiveAccount` = cat21-ord
 *     `/address/{activeAccountAddress}` via getCat21OrdApiClient
 *   - `readWalletStatus`        = Redux getState snapshot
 *   - `readCat21OrdStatus`      = cat21-ord `/status`
 *
 * If a future read-only probe (`validate_intent` dry-run, etc.) lands,
 * it adds a method to this deps object plus a case in
 * `handleReadOnlyProbe`; the route shape here doesn't change.
 */
interface ReadOnlyProbeWires {
  listCatsAtActiveAccount(): Promise<string[]>;
  readWalletStatus(): {
    network: 'mainnet' | 'testnet';
    accountId: string;
    agentMode: { enabled: boolean };
  };
  readCat21OrdStatus(): Promise<{ reachable: boolean; height?: number; cats?: number }>;
}

/**
 * Version of the wire contract between this extension and the native host.
 * Sent in `hello`; the host refuses any other value. Kept equal to the host's
 * `NMH_PROTOCOL_VERSION` (`tools/src/mcp-host/protocol.ts`), pinned by
 * `tools/src/mcp-host/protocol-sync.spec.ts`.
 */
const CAT21_NMH_PROTOCOL_VERSION = 1;

/**
 * The extension's half of the handshake. `readNetwork` is the Bitcoin network
 * of the active network configuration (`null` while unreadable); `subscribe`
 * calls back on every wallet-state change, so a network switch sends a fresh
 * `hello`. The host uses that network only for the `CAT21_REQUIRE_NETWORK`
 * guard of agent runs; policy and signing read the network from the wallet.
 */
interface HelloWires {
  readNetwork(): string | null;
  subscribe(listener: () => void): () => void;
}

interface AttachArgs {
  port: NativeHostPortLike;
  hello: HelloWires;
  storage: SessionStorageLike;
  triggerPopupOpen(route: RouteUrls, urlParams: URLSearchParams): Promise<unknown>;
  onMessage: {
    addListener(
      listener: (msg: unknown, sender?: { id?: string; tab?: unknown; url?: string }) => void
    ): void;
    removeListener(
      listener: (msg: unknown, sender?: { id?: string; tab?: unknown; url?: string }) => void
    ): void;
  };
  readOnlyProbes: ReadOnlyProbeWires;
  /**
   * Integrity check on every cat21-result-bus message. Production
   * closes over `chrome.runtime.id` and asserts the sender is one of
   * our own extension pages (`isOwnExtensionPageSender`: our id and a
   * URL on our own origin). Without this check, any extension
   * page or co-resident extension that learns the `requestId` could
   * inject a forged `result` and the relay would propagate the fake
   * reply to the MCP agent.
   */
  verifyResultBusSender(sender: { id?: string; tab?: unknown; url?: string } | undefined): boolean;
  /**
   * Runs one autonomous request in the background and answers with its
   * result; production wires `runAutonomousCat21Call`. It opens no window.
   */
  runAutonomous(request: { type: string; payload: Cat21Intent }): Promise<Cat21RpcResult>;
}

/**
 * Upper bound on a QUEUED (autonomous) call. Past this it is treated as a
 * stall (a read or a broadcast that never answers), the serialization queue is
 * freed, and the agent gets a typed denial instead of a stuck queue. Set above
 * the MCP host's own 60s `MUTATION_TIMEOUT_MS` so it never preempts a call the
 * host still legitimately awaits. Only autonomous requests are bounded: they
 * never wait for a human, so a timeout here means a genuine stall, never a slow
 * human whose real broadcast would then be mis-reported as failed.
 */
const RELAY_AUTONOMOUS_ROUNDTRIP_TIMEOUT_MS = 120_000;

function relayDeps(args: AttachArgs) {
  return {
    storage: args.storage,
    triggerPopupOpen: async (route: RouteUrls, urlParams: URLSearchParams) => {
      await args.triggerPopupOpen(route, urlParams);
    },
    waitForPopupResult: (requestId: string) =>
      subscribeToCat21Result(args.onMessage, requestId, args.verifyResultBusSender),
  };
}

/**
 * One mutating round-trip that NEVER rejects, so it is safe to chain onto the
 * autonomous serialization queue. A throw becomes a typed `broadcast-failed`
 * denial over the port; when `bounded`, the timeout becomes `result-unknown`,
 * because the call it leaves running can still sign. Either way the agent sees a
 * result rather than a hang, and the queue advances.
 */
/** The bounded call ran out; it may still sign and broadcast. */
class RelayTimeoutError extends Error {
  constructor(ms: number) {
    super(
      `relay round-trip exceeded ${ms}ms; the wallet may still carry it out. Check the wallet's transactions before trying again.`
    );
    this.name = 'RelayTimeoutError';
  }
}

/**
 * Runs an autonomous request in the background and posts its result over the
 * port, unless the call was already answered (`answered()`: its timeout
 * posted `result-unknown`), so the agent gets one answer per request.
 */
async function runInBackground(
  msg: NmhMutatingRequest,
  args: AttachArgs,
  answered: () => boolean
): Promise<void> {
  const result = await args.runAutonomous({ type: msg.type, payload: msg.payload });
  if (answered()) return;
  args.port.postMessage({ type: `${msg.type}:result`, id: msg.id, payload: result });
}

async function relayOneMutatingRequest(
  msg: NmhMutatingRequest,
  args: AttachArgs,
  bounded: boolean
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    // Autonomous requests run in the background, the others in the popup.
    const roundTrip = bounded
      ? runInBackground(msg, args, () => timedOut)
      : relayNmhMessageThroughPopup(msg, args.port, relayDeps(args));
    if (!bounded) {
      await roundTrip;
      return;
    }
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new RelayTimeoutError(RELAY_AUTONOMOUS_ROUNDTRIP_TIMEOUT_MS));
      }, RELAY_AUTONOMOUS_ROUNDTRIP_TIMEOUT_MS);
    });
    await Promise.race([roundTrip, timeout]);
  } catch (err) {
    // A timeout leaves the call running, where it can still sign and
    // broadcast: the outcome is unknown, and an agent retrying on a failure
    // would mint, transfer or bid twice. Anything else stopped before signing.
    const denied: Cat21RpcResult =
      err instanceof RelayTimeoutError
        ? { ok: false, value: { reason: 'result-unknown', detail: `relay-error: ${err.message}` } }
        : {
            ok: false,
            value: {
              reason: 'broadcast-failed',
              detail: `relay-error: ${err instanceof Error ? err.message : String(err)}`,
            },
          };
    try {
      args.port.postMessage({ type: `${msg.type}:result`, id: msg.id, payload: denied });
    } catch {
      // The NMH port is gone (a disconnected port throws synchronously on
      // postMessage). There is no one to deliver to; swallow it so this
      // function keeps its never-reject contract and a dead port cannot
      // poison the autonomous serialization queue for later requests.
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function attachNativeHostToPopupRelay(args: AttachArgs): void {
  // Autonomous calls run one at a time (book the limit, sign, broadcast), so
  // the caps check of one call sees the spend the call before it booked
  // (HARD RULE #12); the ledger's booking is atomic on its own as well. Only
  // `mode: 'autonomous'` requests are queued: they never wait for a human, so
  // the queue never head-of-line-blocks on one. Manual (human-confirmed) NMH
  // requests and read-only probes stay concurrent: a human cannot rapid-fire
  // concurrent approvals, and a timeout on a human-paced popup could
  // mis-report a real broadcast as failed.
  let autonomousQueue: Promise<void> = Promise.resolve();

  // The host treats the extension as connected only after a `hello` with our
  // protocol version and the wallet's Bitcoin network. Sent on connect, and
  // again whenever the network changes; nothing is sent while it is unreadable.
  let announcedNetwork: string | null = null;
  function sendHello() {
    const network = args.hello.readNetwork();
    if (network === null || network === announcedNetwork) return;
    announcedNetwork = network;
    args.port.postMessage({
      type: 'hello',
      payload: { protocolVersion: CAT21_NMH_PROTOCOL_VERSION, network },
    });
  }
  sendHello();
  args.port.onDisconnect.addListener(args.hello.subscribe(sendHello));

  args.port.onMessage.addListener(msg => {
    // Route 1: read-only probe (list_cats / wallet_status /
    // cat21_ord_status). No popup, no keychain, just a one-shot
    // reply over the port. The probe handler catches its own
    // throws and encodes them inline on the payload.
    if (isReadOnlyProbeRequest(msg)) {
      void (async () => {
        const reply = await handleReadOnlyProbe(msg, args.readOnlyProbes);
        args.port.postMessage({ ...reply, id: msg.id });
      })();
      return;
    }
    if (!isNmhMutatingRequest(msg)) {
      // Not a cat21_* mutating call and not a known read-only probe:
      // silently ignore. Future probes / mutating methods that
      // need wallet involvement get a branch here.
      return;
    }
    if (msg.payload.mode === 'autonomous') {
      // `relayOneMutatingRequest` is written to never reject; the trailing
      // `.catch` is defence in depth so no unforeseen rejection can poison the
      // chain and silently drop every later autonomous request.
      autonomousQueue = autonomousQueue
        .then(() => relayOneMutatingRequest(msg, args, true))
        .catch(() => undefined);
      return;
    }
    void relayOneMutatingRequest(msg, args, false);
  });
}
