/**
 * Path 3 (NMH) ⇄ Path 2 (popup) bridge: the chrome.storage.session-
 * backed protocol that lets an external MCP agent's cat21_* call be
 * served by the same popup that serves Path 2's manual flows.
 *
 * Why this exists: Chrome MV3 service workers can be evicted, and the
 * unlocked-keychain state survives only in the popup's React tree
 * (Leather's pattern). The dispatcher cannot sign in the background.
 * Mirroring Leather's `triggerRequestPopupWindowOpen` flow for
 * signPsbt, the NMH listener stashes the inbound intent in
 * `chrome.storage.session`, opens the popup with an opaque
 * `cat21RequestId` URL param, and waits for the popup to message
 * back with the result.
 *
 * The protocol surface is tiny on purpose:
 *
 *   1. Background side
 *      - `stashCat21Request(intent, transport, requestId?)` writes
 *        the intent + transport tag to session storage under
 *        `cat21-request-<requestId>`, returns the URL params the
 *        popup should boot with.
 *      - `routeForIntent(intent)` chooses the matching confirmation
 *        route (mint / transfer / createAsk / acceptBid).
 *      - Caller (the NMH listener, lands next) opens the popup via
 *        `triggerRequestPopupWindowOpen(route, urlParams)` and
 *        subscribes to the corresponding result-message via the
 *        background's internal-message channel.
 *
 *   2. Popup side
 *      - `fetchCat21Request(requestId)` reads the stashed intent
 *        + transport tag back out of session storage. The popup's
 *        `Cat21ConfirmRoute` reads `cat21RequestId` from URL search
 *        params and calls this helper as a fallback when
 *        `location.state.intent` is empty.
 *      - `claimCat21Outgoing(requestId, txid)` stores what is about to
 *        leave before it does, once per request over all windows.
 *      - `endUnsentCat21Request(requestId)` ends a request that sent
 *        nothing, before its refusal is posted.
 *      - `endOverdueCat21Request(requestId)` ends one whose time is up
 *        and tells whether surely nothing left for it.
 *      - `agentAnswerOf(result)` words the window's result for the agent.
 *      - `clearCat21Request(requestId)` is the cleanup the popup
 *        runs after posting the result back (or on tab close).
 *
 * Request-id uniqueness: a coarse `Date.now() + crypto.randomUUID()`
 * combo. Collisions inside one wallet session are negligible; we
 * scope the storage key by the random part so two parallel agent
 * requests don't clobber each other.
 *
 * Why session storage (not local): `chrome.storage.session` is
 * cleared when the browser session ends and never persisted to disk.
 * Intent payloads can carry PSBT bytes the user has not yet signed;
 * leaking them across sessions or to disk is the wrong default.
 *
 * Testability: every external API (`chrome.storage.session`,
 * `crypto.randomUUID`) is read via a thin shim so specs can stub.
 */
import { isAgentRequestOver } from '@shared/cat21/agent-request-end';
import { BID_IS_KEPT, BID_MAY_BE_POSTED } from '@shared/cat21/kept-bids';
import { ASK_IS_OPEN, outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { RouteUrls } from '@shared/route-urls';
import { storedWalletId } from '@shared/storage/wallet-of-window';

import type { Cat21Transport } from './mode-resolver';
import type { Cat21Intent, Cat21RpcResult } from './types';

/**
 * Shape persisted under `cat21-request-<id>` in
 * `chrome.storage.session`. The popup reads this back and reconstructs
 * the dispatcher-equivalent `{ intent, transport }` for
 * `Cat21RpcService`.
 *
 * The transport tag is what tells the popup whether to autoconfirm
 * (`'mcp-nmh'`) or wait for a user click (`'popup'`); the mode
 * resolver further gates whether autonomous signing is permitted.
 */
// HACK -- Cat21: removed `export` (pre-wired for iter 12 NMH listener + popup-side hook; restore on wire-up). HARD RULE #5: restore on consumer wire-up.
interface Cat21StashedRequest {
  intent: Cat21Intent;
  transport: Cat21Transport;
  /** The stored wallet the request came for; no other one answers it. */
  walletId: string | null;
  /**
   * ms-since-epoch when the call arrived, before anything was read for it. The end of an
   * agent's request counts from it (`AGENT_REQUEST_MS`).
   */
  stashedAt: number;
  /**
   * The transaction the confirmed request sends, or the one a bid becomes once
   * its seller signs; null for an ask, which has none. Written before anything
   * leaves the window, so it means: it may have left.
   */
  outgoingTxid?: string | null;
}

/**
 * Stored in place of a request that ended before anything left, until its answer is heard. To
 * every window the request is over.
 */
interface UnsentRequest {
  isUnsent: true;
  /** The stored wallet the request came for: with another one it goes (`removeLeftOver`). */
  walletId: string | null;
}

/**
 * Minimal storage shim. Production passes the global
 * `chrome.storage.session`; specs pass an in-memory record. We deliberately
 * narrow the shape (only the three calls we use) so the production
 * type doesn't drag the whole `chrome` types into the test runtime.
 */
export interface SessionStorageLike {
  set(items: Record<string, unknown>): Promise<void>;
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  remove(keys: string | string[]): Promise<void>;
}

/**
 * Storage-key format. Includes the opaque random part so two parallel
 * requests don't collide. The popup reads back via the same key.
 */
export function cat21RequestStorageKey(requestId: string): string {
  return `cat21-request-${requestId}`;
}

/**
 * The opaque request-id is generated here and returned to the caller
 * so the background can use the same id when later matching the
 * popup's result-message back to the original NMH request.
 *
 * The popup never sees the NMH-side request-id; only the storage id.
 * The background's NMH listener maintains a map
 * `popupRequestId → nmhRequestId` so it can write the result back
 * over the right NMH port-message id.
 */
// HACK -- Cat21: removed `export` (consumed inline by stashCat21Request; restore if the NMH listener wants the type directly). HARD RULE #5: restore on consumer wire-up.
interface StashCat21RequestArgs {
  intent: Cat21Intent;
  transport: Cat21Transport;
  storage: SessionStorageLike;
  /** Optional injected id (specs); production calls `crypto.randomUUID`. */
  generateId?(): string;
  /** When the call arrived; `Date.now` for one that is stored as it arrives. */
  now?(): number;
}

// HACK -- Cat21: removed `export` (return type of stashCat21Request; consumers read fields via inference). HARD RULE #5: restore on consumer wire-up.
interface StashCat21RequestResult {
  /** The popup-side request id; goes into the URL as `cat21RequestId`. */
  requestId: string;
  /** Pre-built search params; pass to `triggerRequestPopupWindowOpen`. */
  urlParams: URLSearchParams;
}

export async function stashCat21Request(
  args: StashCat21RequestArgs
): Promise<StashCat21RequestResult> {
  const generateId = args.generateId ?? (() => crypto.randomUUID());
  const now = args.now ?? (() => Date.now());
  const requestId = generateId();
  const stashed: Cat21StashedRequest = {
    intent: args.intent,
    transport: args.transport,
    walletId: await storedWalletId(),
    stashedAt: now(),
  };
  await args.storage.set({ [cat21RequestStorageKey(requestId)]: stashed });
  const urlParams = new URLSearchParams();
  urlParams.set('cat21RequestId', requestId);
  return { requestId, urlParams };
}

/**
 * How long the storage may take before its answer counts as missing.
 * @knipignore -- used in this file; exported for its spec.
 */
export const REQUEST_STORAGE_TIMEOUT_MS = 3_000;

/** The storage took too long. A person and an agent are told that it was not read, not this. */
export class RequestStorageTimeoutError extends Error {
  constructor() {
    super('the storage of the requests did not answer');
    this.name = 'RequestStorageTimeoutError';
  }
}

/**
 * The answer of the storage, the one of the wallet included, or an error once it takes too
 * long: an agent and a person wait for it. What the storage still does after that changes
 * nothing for the caller.
 */
export function inTime<T>(answer: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new RequestStorageTimeoutError()),
      REQUEST_STORAGE_TIMEOUT_MS
    );
    answer.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Read back the stashed intent. The popup calls this from
 * `Cat21ConfirmRoute` when the URL carries a `cat21RequestId` query
 * param. Returns `null` when the key is missing, most often because
 * the wallet was restarted between popup-open and popup-load, and when
 * another wallet is stored than the one the request came for; the
 * route surfaces that as "request expired" rather than a crash. An
 * agent's request whose time is up is over for every window as well.
 */
export async function fetchCat21Request(
  storage: SessionStorageLike,
  requestId: string
): Promise<Cat21StashedRequest | null> {
  const found = await readStored(storage, requestId);
  if (!found || 'isUnsent' in found || found.walletId !== (await inTime(storedWalletId())))
    return null;
  // Asked last, since the reads take their time.
  return isTimeUp(found) ? null : found;
}

/** Whether it is an agent's request whose time is up and that nothing left for so far. */
function isTimeUp({ transport, outgoingTxid, stashedAt }: Cat21StashedRequest): boolean {
  return transport === 'mcp-nmh' && outgoingTxid === undefined && isAgentRequestOver(stashedAt);
}

/** What is stored for a request, whichever wallet it is of. */
async function readStored(
  storage: SessionStorageLike,
  requestId: string
): Promise<Cat21StashedRequest | UnsentRequest | undefined> {
  const key = cat21RequestStorageKey(requestId);
  const result = await inTime(storage.get(key));
  return result[key] as Cat21StashedRequest | UnsentRequest | undefined;
}

export async function clearCat21Request(
  storage: SessionStorageLike,
  requestId: string
): Promise<void> {
  await storage.remove(cat21RequestStorageKey(requestId));
}

/**
 * One change of a request after the other, over all windows and the service
 * worker, so that each one sees what the one before it stored. It rejects when that takes
 * too long, and `isOver` tells the change so.
 */
async function withCat21Request<T>(
  requestId: string,
  change: (isOver: () => boolean) => Promise<T>
): Promise<T> {
  let hasRejected = false;
  try {
    return await inTime(
      navigator.locks.request(cat21RequestStorageKey(requestId), () => change(() => hasRejected))
    );
  } catch (cause) {
    hasRejected = true;
    throw cause;
  }
}

/** Whether a request may send, and if not, why: another one of it may have left, or it is over. */
type OutgoingClaim = 'claimed' | 'already-out' | 'ended';

/**
 * Stores what a confirmed request is about to send. Checked and stored in one
 * step: of all windows with the request, one gets `claimed`, once. Whoever does
 * not get it sends nothing, nor does a window whose claim could not be stored.
 */
export function claimCat21Outgoing(
  storage: SessionStorageLike,
  requestId: string,
  outgoingTxid: string | null
): Promise<OutgoingClaim> {
  return withCat21Request(requestId, async isOver => {
    const stashed = await fetchCat21Request(storage, requestId);
    // The window has given up on this claim and sends nothing.
    if (!stashed || isOver()) return 'ended';
    if (stashed.outgoingTxid !== undefined) return 'already-out';
    await storage.set({ [cat21RequestStorageKey(requestId)]: { ...stashed, outgoingTxid } });
    return 'claimed';
  });
}

/**
 * How a request that is to end without a transaction was found: `unsent` if a window or the
 * service worker ended it before, `gone` if nothing is stored that tells what became of it.
 */
type UnsentEnd =
  | { state: 'ended' }
  | { state: 'unsent' }
  | { state: 'gone' }
  | { state: 'out'; txid: string | null };

/**
 * Ends a request that sent nothing, so that no window sends for it any more.
 * One that may have sent stays as it is, also when another wallet is stored by now.
 */
export function endUnsentCat21Request(
  storage: SessionStorageLike,
  requestId: string
): Promise<UnsentEnd> {
  return withCat21Request(requestId, async () => {
    const found = await readStored(storage, requestId);
    if (!found) return { state: 'gone' };
    if ('isUnsent' in found) return { state: 'unsent' };
    if (found.outgoingTxid !== undefined) return { state: 'out', txid: found.outgoingTxid };
    await markUnsent(storage, requestId, found);
    return { state: 'ended' };
  });
}

async function markUnsent(
  storage: SessionStorageLike,
  requestId: string,
  { walletId }: Cat21StashedRequest
): Promise<void> {
  const unsent: UnsentRequest = { isUnsent: true, walletId };
  // A full storage still removes, and that ends the request as well.
  await storage
    .set({ [cat21RequestStorageKey(requestId)]: unsent })
    .catch(() => clearCat21Request(storage, requestId));
}

/**
 * Ends an agent's request whose time is up, and tells whether the request is over and surely
 * nothing left for it. False says nothing: it still runs, may have left, or is gone.
 */
export function endOverdueCat21Request(
  storage: SessionStorageLike,
  requestId: string
): Promise<boolean> {
  return withCat21Request(requestId, async () => {
    const found = await readStored(storage, requestId);
    if (!found) return false;
    if ('isUnsent' in found) return true;
    if (!isTimeUp(found)) return false;
    await markUnsent(storage, requestId, found);
    return true;
  });
}

/** A result without the wallet's code for a refusal, which picks a sentence in a window. */
function withoutRefusalCode(result: Cat21RpcResult): Cat21RpcResult {
  if (result.ok) return result;
  const { sendRefusal: _ofTheWindow, ...value } = result.value;
  return { ok: false, value };
}

/**
 * The result of a window as its agent gets it. A bid nobody knows the outcome of is no failure,
 * and the signed bid goes with the window.
 */
export function agentAnswerOf(result: Cat21RpcResult): Cat21RpcResult {
  const answer = withoutRefusalCode(result);
  if (answer.ok || !answer.value.detail?.includes(BID_IS_KEPT)) return answer;
  const detail = answer.value.detail.replace(BID_IS_KEPT, BID_MAY_BE_POSTED);
  return { ok: false, value: { ...answer.value, reason: 'result-unknown', detail } };
}

/** What an agent hears when nobody knows whether what it asked for left the wallet. */
function mayHaveLeft(action: Cat21ActionKind | null): string {
  if (action === 'place_bid') return BID_MAY_BE_POSTED;
  return action === 'create_ask' ? ASK_IS_OPEN : outcomeUnknownText.line;
}

/**
 * The answer to a request whose transaction, bid or ask may have left, named by its txid if it is
 * known: of a bid that is the one it becomes once its seller signs.
 */
export function outcomeUnknownResult(
  txid: string | null,
  action: Cat21ActionKind | null
): Cat21RpcResult {
  const line = mayHaveLeft(action);
  return {
    ok: false,
    value: { reason: 'result-unknown', detail: txid === null ? line : `${txid}: ${line}` },
  };
}

/**
 * Maps the inbound NMH method name to the corresponding Cat21 popup
 * confirmation route. Each one points at the same `Cat21ConfirmRoute`
 * container (registered four times in `app-routes.tsx`); the distinct
 * URLs exist only so an open popup can be visually identified by its
 * URL bar during dev.
 *
 * Throws on an unknown method. The NMH dispatcher checks the type
 * union upstream, but this is the second-line defence: a future MCP
 * tool the host adds (`cat21_burn`?) without updating this map would
 * crash here rather than silently navigating to the wrong popup.
 */
export function routeForCat21IntentType(
  intentType:
    | 'cat21_mint'
    | 'cat21_transfer'
    | 'cat21_create_ask'
    | 'cat21_accept_bid'
    | 'cat21_place_bid'
): RouteUrls {
  switch (intentType) {
    case 'cat21_mint':
      return RouteUrls.Cat21MintConfirm;
    case 'cat21_transfer':
      return RouteUrls.Cat21TransferConfirm;
    case 'cat21_create_ask':
      return RouteUrls.Cat21CreateAskConfirm;
    case 'cat21_accept_bid':
      return RouteUrls.Cat21AcceptBidConfirm;
    case 'cat21_place_bid':
      return RouteUrls.Cat21BuyConfirm;
    default: {
      const exhaustive: never = intentType;
      throw new Error(`routeForCat21IntentType: unknown type ${String(exhaustive)}`);
    }
  }
}

/** The five typed actions, named as the SDK gate names its operation kinds. */
export type Cat21ActionKind = 'mint' | 'transfer' | 'create_ask' | 'accept_bid' | 'place_bid';

/**
 * The action a confirmation route DECLARES: the inverse of
 * `routeForCat21IntentType`. The background opens the route that matches the
 * NMH method name (Path 3) and each action's own page navigates to its own
 * route (Path 2), so the route carries the declared action and the popup
 * executes exactly that one, never the action the payload's shape suggests
 * (HARD RULE #6). `null` for any other path.
 */
export function cat21ActionForRoute(pathname: string): Cat21ActionKind | null {
  switch (pathname) {
    case RouteUrls.Cat21MintConfirm:
      return 'mint';
    case RouteUrls.Cat21TransferConfirm:
      return 'transfer';
    case RouteUrls.Cat21CreateAskConfirm:
      return 'create_ask';
    case RouteUrls.Cat21AcceptBidConfirm:
      return 'accept_bid';
    case RouteUrls.Cat21BuyConfirm:
      return 'place_bid';
    default:
      return null;
  }
}
