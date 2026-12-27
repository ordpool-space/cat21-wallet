/**
 * Read-only NMH probe handler. The MCP host sends six read-only
 * messages that need no popup and no signature (`list_cats`,
 * `wallet_status`, `fee_rates`, `orderbook_asks`, `orderbook_bids`,
 * `cat21_ord_status`) and expects a
 * `{type, payload}` reply over the NMH port. This module is the
 * wallet-side handler; `makeReadOnlyProbeWires` reads the answers.
 *
 * Protocol (matches `tools/src/mcp-host/host.ts`):
 *
 *   in : { type: 'list_cats',         id: string }
 *   out: { type: 'list_cats:result',
 *          payload: [{ catId, catNumber, outpoint, valueSats }] }
 *
 *   in : { type: 'wallet_status',     id: string }
 *   out: { type: 'wallet_status:result',
 *          payload: { connected, unlocked, network, agentMode,
 *                     paymentAddress, ordinalsAddress, spendableSats,
 *                     protectedSats, uncheckedSats, uncheckedCauses,
 *                     heldSats, limits, next } }
 *
 *   in : { type: 'fee_rates',         id: string }
 *   out: { type: 'fee_rates:result',
 *          payload: { fastSatPerVb, normalSatPerVb, slowSatPerVb } }
 *
 *   in : { type: 'orderbook_asks',   id: string, payload?: { page } }
 *   out: { type: 'orderbook_asks:result',
 *          payload: { items: [{ catId, catNumber, priceSats,
 *                               sellerPaymentAddress }], nextPage } }
 *
 *   in : { type: 'orderbook_bids',       id: string, payload?: { page } }
 *   out: { type: 'orderbook_bids:result',
 *          payload: { items: [{ bidId, catId, bidSats,
 *                               buyerOrdinalsAddress }], nextPage } }
 *
 *   in : { type: 'cat21_ord_status',  id: string }
 *   out: { type: 'cat21_ord_status:result',
 *          payload: { reachable: boolean, ... } }
 *          or { error } on a network that has no cat21-ord
 *
 * Everything is dependency-injected so the spec can drive the
 * handler without a real `chrome.runtime.connectNative` port or a
 * live cat21-ord; production passes `makeReadOnlyProbeWires`.
 *
 * Why no popup involvement: these probes change no chain state and
 * surface no secret. Key access decrypts the seed to derive the
 * addresses, and only public values (addresses, balance, cats,
 * limits) come back. The point of cat-21 mode is that the agent can
 * orient itself without bothering the user.
 */
import { NoServerError } from '@leather.io/models';

/** Reply envelope shape; the host parses `type.endsWith(':result')`. */
// HACK -- Cat21: removed `export` (post-message envelope shape; consumers construct inline). HARD RULE #5.
interface ReadOnlyProbeReply {
  type:
    | 'list_cats:result'
    | 'wallet_status:result'
    | 'fee_rates:result'
    | 'orderbook_asks:result'
    | 'orderbook_bids:result'
    | 'cat21_ord_status:result'
    | 'unknown_probe:result';
  payload: unknown;
}

/** Inbound read-only request, before validation. */
// HACK -- Cat21: removed `export` (typed shape internal to the dispatcher). HARD RULE #5.
interface ReadOnlyProbeRequest {
  type:
    | 'list_cats'
    | 'wallet_status'
    | 'fee_rates'
    | 'orderbook_asks'
    | 'orderbook_bids'
    | 'cat21_ord_status';
  id: string;
  /** The tool's arguments (`orderbook_asks`, `orderbook_bids`: `{ page? }`). */
  payload?: unknown;
}

export function isReadOnlyProbeRequest(msg: unknown): msg is ReadOnlyProbeRequest {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (typeof m.id !== 'string') return false;
  return (
    m.type === 'list_cats' ||
    m.type === 'wallet_status' ||
    m.type === 'fee_rates' ||
    m.type === 'orderbook_asks' ||
    m.type === 'orderbook_bids' ||
    m.type === 'cat21_ord_status'
  );
}

/**
 * cat21-ord status: what the indexer reports about itself.
 * Production reads cat21-ord's `/status` endpoint. The probe surfaces
 * the four fields an agent might care about; everything else stays
 * private to the wallet.
 */
// HACK -- Cat21: removed `export` (consumer reads via the readCat21OrdStatus signature). HARD RULE #5.
interface Cat21OrdStatusSnapshot {
  reachable: boolean;
  height?: number;
  cats?: number;
}

interface HandleReadOnlyProbeDeps {
  /** The active account's cats. */
  listCatsAtActiveAccount(): Promise<unknown[]>;
  /** The wallet's status for the agent. */
  readWalletStatus(): Promise<unknown>;
  /** The wallet's three fee-rate tiers. */
  readFeeRates(): Promise<unknown>;
  /** A page (from 1) of the orderbook's open asks. */
  orderbookAsks(page: number): Promise<unknown>;
  /** A page (from 1, by own cats) of the open bids on the account's own cats. */
  orderbookBids(page: number): Promise<unknown>;
  /** The cat21-ord status snapshot; `NoServerError` on a network that has no cat21-ord. */
  readCat21OrdStatus(): Promise<Cat21OrdStatusSnapshot>;
}

/**
 * Run one probe end-to-end and return the reply the NMH attach
 * should post back over the port. The caller is responsible for the
 * actual `port.postMessage(reply)`, which keeps this module testable
 * without a fake port and lets the attach add the response id
 * verbatim.
 *
 * If any of the deps throws, the reply payload encodes the error
 * inline so the agent learns the probe failed (rather than
 * silently empty data, which it might confuse with "no cats").
 */
export async function handleReadOnlyProbe(
  req: ReadOnlyProbeRequest,
  deps: HandleReadOnlyProbeDeps
): Promise<ReadOnlyProbeReply> {
  switch (req.type) {
    case 'list_cats': {
      try {
        const cats = await deps.listCatsAtActiveAccount();
        return { type: 'list_cats:result', payload: cats };
      } catch (err) {
        return {
          type: 'list_cats:result',
          payload: { error: errorMessage(err) },
        };
      }
    }
    case 'wallet_status': {
      try {
        return { type: 'wallet_status:result', payload: await deps.readWalletStatus() };
      } catch (err) {
        return {
          type: 'wallet_status:result',
          payload: { error: errorMessage(err) },
        };
      }
    }
    case 'fee_rates': {
      try {
        return { type: 'fee_rates:result', payload: await deps.readFeeRates() };
      } catch (err) {
        return { type: 'fee_rates:result', payload: { error: errorMessage(err) } };
      }
    }
    case 'orderbook_asks': {
      try {
        return { type: 'orderbook_asks:result', payload: await deps.orderbookAsks(pageOf(req)) };
      } catch (err) {
        return { type: 'orderbook_asks:result', payload: { error: errorMessage(err) } };
      }
    }
    case 'orderbook_bids': {
      try {
        return { type: 'orderbook_bids:result', payload: await deps.orderbookBids(pageOf(req)) };
      } catch (err) {
        return { type: 'orderbook_bids:result', payload: { error: errorMessage(err) } };
      }
    }
    case 'cat21_ord_status': {
      try {
        const status = await deps.readCat21OrdStatus();
        return { type: 'cat21_ord_status:result', payload: status };
      } catch (err) {
        // Without a cat21-ord nothing can be down, so the answer does not say `reachable`.
        if (err instanceof NoServerError) {
          return { type: 'cat21_ord_status:result', payload: { error: err.message } };
        }
        return {
          type: 'cat21_ord_status:result',
          payload: { reachable: false, error: errorMessage(err) },
        };
      }
    }
    default: {
      const exhaustive: never = req.type;
      throw new Error(`handleReadOnlyProbe: unknown type ${String(exhaustive)}`);
    }
  }
}

/** The `page` argument of a paged read, 1 when the agent sends none. */
function pageOf(req: ReadOnlyProbeRequest): number {
  const payload = req.payload;
  if (typeof payload !== 'object' || payload === null || !('page' in payload)) return 1;
  return typeof payload.page === 'number' ? payload.page : Number.NaN;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
