/**
 * Bridges an inbound NMH cat21_* mutating request into the popup-side
 * Cat21RpcService that owns the keychain; every signing operation an
 * agent asks for goes this way.
 *
 * Lifecycle of one cat21_* call from an MCP agent:
 *
 *   1. agent sends `{ id, type: 'cat21_*', payload: <intent> }` over
 *      the NMH connectNative port
 *   2. background's NMH listener calls `relayNmhMessageThroughPopup`
 *      (this module). It:
 *        a. stashes the intent in chrome.storage.session via
 *           `stashCat21Request`, getting back a `requestId` +
 *           `urlParams`
 *        b. calls the injected `triggerPopupOpen(route, urlParams)`
 *           (production wires `triggerRequestPopupWindowOpen` from
 *           `background/messaging/rpc-request-utils.ts`)
 *        c. awaits `waitForPopupResult(requestId)`, the listener for
 *           chrome.runtime messages carrying the popup's
 *           Cat21RpcResult (wired in iter 12d's background message
 *           handler)
 *        d. posts the result back over the NMH port with the
 *           agent-side `id` so the MCP host can resolve its pending
 *           promise
 *           A window closed after its request may have sent something
 *           is answered with `result-unknown` and the txid, one closed
 *           before that with the refusal of "Cancel". A request nothing
 *           left for within `AGENT_REQUEST_MS` ends, and the agent hears so
 *        e. clears the storage entry
 *
 * Why every step is dependency-injected: the production callbacks
 * (`triggerRequestPopupWindowOpen`, the chrome.runtime listener,
 * `chrome.storage.session`) all need a Chrome-extension environment.
 * Specs pass in-memory equivalents; without the seams every test
 * would have to monkey-patch the global `chrome` object.
 *
 * Error handling: any throw from the inner pipeline (popup open
 * fails, popup never replies, storage error) bubbles back to the
 * caller of `relayNmhMessageThroughPopup`, which is responsible for
 * posting an error reply over the NMH port (the listener wire-up in
 * `attachNativeHostToPopupRelay` does that translation).
 */
import {
  isAgentRequestOver,
  msToEndOfAgentRequest,
  requestOverText,
} from '@shared/cat21/agent-request-end';
import { type RouteUrls } from '@shared/route-urls';

import {
  type Cat21ActionKind,
  type SessionStorageLike,
  cat21ActionForRoute,
  clearCat21Request,
  endUnsentCat21Request,
  outcomeUnknownResult,
  routeForCat21IntentType,
  stashCat21Request,
} from './popup-bridge';
import type { Cat21RpcResult } from './types';

/**
 * The NMH mutating request types we relay into the popup, one per
 * `Cat21RpcService` method; the MCP host's `cat21_accept_bid` arrives here
 * as `cat21_accept_bid` with its `replyType`.
 */
// HACK -- Cat21: removed `export` (used as the parameter shape; consumers read fields via inference). HARD RULE #5: restore on broader use.
interface RelayableNmhRequest {
  id: string;
  type:
    | 'cat21_mint'
    | 'cat21_transfer'
    | 'cat21_create_ask'
    | 'cat21_accept_bid'
    | 'cat21_place_bid';
  payload: import('./types').Cat21Intent;
  /**
   * The tool the answer goes out under, when the request runs as another:
   * an orderbook-form `cat21_accept_bid` answers under its own type. Absent, it is `type`.
   */
  replyType?: string;
  /** When the call arrived; now for one that is relayed as it arrives. */
  arrivedAt?: number;
}

/**
 * The minimal NMH port surface this module touches: only
 * `postMessage`. Defined locally so tests can use the same
 * in-memory fake as `attach-native-host-to-popup-relay.spec.ts`.
 */
// HACK -- Cat21: removed `export` (internal port-fake contract). HARD RULE #5.
interface NmhPortPostMessage {
  postMessage(message: unknown): void;
}

/**
 * Signatures of the three Chrome-runtime-touching callbacks the
 * background needs to wire. Specs inject in-memory stand-ins.
 *
 *   - `triggerPopupOpen`: production = `triggerRequestPopupWindowOpen`
 *     from `background/messaging/rpc-request-utils.ts`.
 *   - `waitForPopupResult`: production = a one-shot subscription on
 *     `chrome.runtime.onMessage` filtered by `requestId`. Returns
 *     the `Cat21RpcResult` the popup posted.
 *   - `storage`: production = `chrome.storage.session` adapted to
 *     `SessionStorageLike` (same adapter the popup uses).
 */
// HACK -- Cat21: removed `export` (caller passes inline; restore on broader use). HARD RULE #5.
interface RelayNmhMessageDeps {
  storage: SessionStorageLike;
  /** Resolves with the window that was opened. */
  triggerPopupOpen(route: RouteUrls, urlParams: URLSearchParams): Promise<unknown>;
  waitForPopupResult(requestId: string): Promise<Cat21RpcResult>;
  /** Resolves once the window `triggerPopupOpen` opened is closed. */
  waitForPopupClose(opened: unknown): Promise<void>;
}

/**
 * The answer once the window is closed and told nothing: nobody is left to. A request
 * that sent nothing ends here, so no other window sends for it after the refusal.
 */
async function answerOfClosedPopup(
  closed: Promise<void>,
  storage: SessionStorageLike,
  requestId: string,
  route: RouteUrls
): Promise<Cat21RpcResult> {
  await closed;
  const action = cat21ActionForRoute(route);
  const end = await endUnsentCat21Request(storage, requestId).catch(() => null);
  // Nothing stored any more: nothing tells whether something left before that.
  if (end === null || end.state === 'gone') return outcomeUnknownResult(null, action);
  if (end.state === 'out') return outcomeUnknownResult(end.txid, action);
  return {
    ok: false,
    value: { reason: 'transport-not-trusted-for-autonomous', detail: 'user-rejected' },
  };
}

/** The answer to a request that is over, and that surely nothing left for. */
function requestOver(...told: Parameters<typeof requestOverText>): Cat21RpcResult {
  return {
    ok: false,
    value: { reason: 'broadcast-failed', detail: requestOverText(...told) },
  };
}

/**
 * The answer once the time of the request is up. It ends here, so no window sends for it after
 * that. One that may have left before is answered by its window.
 */
async function answerAtTheEnd(
  storage: SessionStorageLike,
  requestId: string,
  action: Cat21ActionKind | null,
  onUnsent: () => void
): Promise<Cat21RpcResult> {
  const end = await endUnsentCat21Request(storage, requestId).catch(() => null);
  if (end?.state === 'out') return new Promise(() => undefined);
  if (end === null || end.state === 'gone') return outcomeUnknownResult(null, action);
  onUnsent();
  return requestOver('a person', action);
}

/**
 * One cat21_* roundtrip. Caller-side error handling: any throw
 * bubbles up so the NMH listener can ship an error reply back over
 * the port. The storage entry is cleared in a `finally` so a popup
 * crash doesn't leak intents.
 */
export async function relayNmhMessageThroughPopup(
  msg: RelayableNmhRequest,
  port: NmhPortPostMessage,
  deps: RelayNmhMessageDeps
): Promise<void> {
  const { arrivedAt = Date.now() } = msg;
  const route = routeForCat21IntentType(msg.type);
  const action = cat21ActionForRoute(route);
  function answer(result: Cat21RpcResult) {
    port.postMessage({
      type: `${msg.replyType ?? msg.type}:result`,
      id: msg.id,
      payload: result,
    });
  }
  // What was read for it took too long, so nobody is asked any more.
  if (isAgentRequestOver(arrivedAt)) {
    answer(requestOver('nobody', action));
    return;
  }
  const { requestId, urlParams } = await stashCat21Request({
    intent: msg.payload,
    transport: 'mcp-nmh',
    storage: deps.storage,
    now: () => arrivedAt,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isOver = false;
  /** The window that still shows the request; null when none opened. */
  let closed: Promise<void> | null = null;
  try {
    const opened = await deps.triggerPopupOpen(route, urlParams);
    const closing = deps.waitForPopupClose(opened);
    if (opened) closed = closing;
    const timeUp = new Promise<void>(resolve => {
      timer = setTimeout(resolve, msToEndOfAgentRequest(arrivedAt));
    });
    answer(
      await Promise.race([
        deps.waitForPopupResult(requestId),
        answerOfClosedPopup(closing, deps.storage, requestId, route),
        timeUp.then(() =>
          answerAtTheEnd(deps.storage, requestId, action, () => {
            isOver = true;
          })
        ),
      ])
    );
  } finally {
    clearTimeout(timer);
    // The window reads there that surely nothing was sent, also when it is loaded again.
    if (isOver) await closed;
    await clearCat21Request(deps.storage, requestId);
  }
}
