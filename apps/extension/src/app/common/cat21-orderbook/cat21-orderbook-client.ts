/**
 * HTTP client for the CAT-21 Orderbook (backend2.cat21.space).
 *
 * Uses axios; it moves to native `fetch` when this client is next
 * reworked (repo HARD RULE #4). The
 * extension's `https://backend2.cat21.space/*` host permission
 * exempts these calls from CORS, so the backend's browser-origin
 * allowlist doesn't apply.
 *
 * Error mapping is exhaustive on our side: every failure lands in
 * the `Cat21OrderbookErrorCode` union: UI copy renders from codes,
 * never raw HTTP statuses. On 401 the caller is expected to
 * `clearCat21Session` + optionally retry once with a fresh token.
 */
import axios, { isAxiosError } from 'axios';

import { type BitcoinNetwork, NoServerError, requireServerFor } from '@leather.io/models';

import { bidRefusalOf } from '@shared/cat21/bid-refusals';

import {
  Cat21OrderbookBidError,
  Cat21OrderbookCreateAskRequest,
  Cat21OrderbookCreateBidRequest,
  Cat21OrderbookError,
  Cat21OrderbookErrorCode,
  Cat21SessionHeaders,
} from './cat21-orderbook.types';

type Cat21OrderbookResult<T> = { ok: true; value: T } | { ok: false; error: Cat21OrderbookError };

/**
 * Backend rejection codes we surface verbatim; anything else maps
 * to the generic 'rejected' with the raw code in `detail`.
 */
const PASSTHROUGH_CODES: readonly Cat21OrderbookErrorCode[] = [
  'not-current-owner',
  'cats-bundle-drift',
  'outpoint-mismatch',
  'cat-not-found',
  'network-mismatch',
];

function isPassthroughCode(code: string): code is Cat21OrderbookErrorCode {
  return (PASSTHROUGH_CODES as readonly string[]).includes(code);
}

function mapHttpError(err: unknown): Cat21OrderbookError {
  if (err instanceof NoServerError) return { code: 'no-orderbook', detail: err.message };
  if (!isAxiosError(err) || !err.response) {
    return { code: 'network-error', detail: err instanceof Error ? err.message : String(err) };
  }
  const { status, data } = err.response;
  if (status === 401) return { code: 'session-rejected' };
  if (status === 429) return { code: 'rate-limited' };
  // NestJS error bodies carry the rejection code on `message` (string
  // or string[]) or a custom `code` field, depending on the layer that
  // threw. Probe both, verbatim-map the known ownership codes.
  const raw = (data ?? {}) as { message?: string | string[]; code?: string };
  const candidates = [
    ...(typeof raw.code === 'string' ? [raw.code] : []),
    ...(typeof raw.message === 'string' ? [raw.message] : []),
    ...(Array.isArray(raw.message) ? raw.message : []),
  ];
  const known = candidates.find(isPassthroughCode);
  if (known) return { code: known };
  return { code: 'rejected', detail: candidates[0] ?? `http-${status}` };
}

/**
 * Whether a failed ask may be published all the same: no answer, a 5xx, or a 401 that is
 * none of the orderbook's own, whose check of the sign-in is the same for asks and bids.
 */
function mayBePublished(err: unknown): boolean {
  if (err instanceof NoServerError) return false;
  if (!isAxiosError(err) || !err.response) return true;
  const { status, data } = err.response;
  return status >= 500 || (status === 401 && bidRefusalOf(status, data) === null);
}

/** A code only for a listed answer (`bidRefusalOf`); a 5xx and any other one is `rejected`. */
function mapBidHttpError(err: unknown): Cat21OrderbookBidError {
  if (err instanceof NoServerError) return { code: 'no-orderbook', detail: err.message };
  if (!isAxiosError(err) || !err.response) {
    return { code: 'network-error', detail: err instanceof Error ? err.message : String(err) };
  }
  const { status, data } = err.response;
  const refusal = bidRefusalOf(status, data);
  if (refusal !== null) return { code: refusal };
  // Not the orderbook's own 401: a fresh session may still help, and the outcome is open.
  if (status === 401) return { code: 'session-rejected' };
  return { code: 'rejected', detail: `http-${status}` };
}

/**
 * POST /api/v1/bids: publish (or overwrite) a buyer's bid on a cat
 * UTXO. Auth is twofold: the half-signed PSBT's SIGHASH_ALL signatures
 * commit the funds (the backend verifies them cryptographically against
 * the chain), AND a session token proving control of the buyer's
 * ordinals address, so a bid can only be filed under an address the
 * caller owns: the backend upserts on
 * `(network, cat_txid, cat_vout, buyer_ordinals_address)`, so without
 * this anyone could overwrite a rival's bid on the same cat. Session
 * headers are built by the caller via `getOrCreateCat21Session`, same
 * as the ask publish/unlist flows.
 */
export async function postBidToCat21Orderbook(args: {
  request: Cat21OrderbookCreateBidRequest;
  headers: Cat21SessionHeaders;
  /** The network whose orderbook is asked; one without an orderbook asks nobody. */
  network: BitcoinNetwork;
}): Promise<{ ok: true } | { ok: false; error: Cat21OrderbookBidError }> {
  try {
    const baseUrl = requireServerFor('orderbook', args.network);
    await axios.post(`${baseUrl}/api/v1/bids`, args.request, {
      headers: { 'Content-Type': 'application/json', ...args.headers },
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: mapBidHttpError(err) };
  }
}

/**
 * POST /api/v1/asks: create or overwrite the ask for
 * `request.catNumber`. Re-POSTing with a new price is the supported
 * "edit" path (backend upserts).
 */
export async function publishCat21Ask(args: {
  request: Cat21OrderbookCreateAskRequest;
  headers: Cat21SessionHeaders;
  /** The network whose orderbook is asked; one without an orderbook asks nobody. */
  network: BitcoinNetwork;
}): Promise<{ ok: true } | { ok: false; error: Cat21OrderbookError; mayBePublished: boolean }> {
  try {
    const baseUrl = requireServerFor('orderbook', args.network);
    await axios.post(`${baseUrl}/api/v1/asks`, args.request, {
      headers: { 'Content-Type': 'application/json', ...args.headers },
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: mapHttpError(err), mayBePublished: mayBePublished(err) };
  }
}

/**
 * DELETE /api/v1/asks/cat/:catNumber: seller unlists. Same
 * session-header auth as POST; backend checks the session address
 * matches the ask's seller.
 */
export async function unlistCat21(args: {
  catNumber: number;
  headers: Cat21SessionHeaders;
  /** The network whose orderbook is asked; one without an orderbook asks nobody. */
  network: BitcoinNetwork;
}): Promise<Cat21OrderbookResult<void>> {
  try {
    const baseUrl = requireServerFor('orderbook', args.network);
    await axios.delete(`${baseUrl}/api/v1/asks/cat/${args.catNumber}`, {
      headers: { ...args.headers },
    });
    return { ok: true, value: undefined };
  } catch (err) {
    return { ok: false, error: mapHttpError(err) };
  }
}

/**
 * GET /api/v1/asks/cat/:catNumber: public read, no auth.
 * `null` when the cat has no active ask: the backend answers 200 with a
 * `null` body. Used to render the "already listed for X sats" state on the
 * sell form.
 */
export async function fetchCat21AskForCat(args: {
  catNumber: number;
  /** The network whose orderbook is asked; one without an orderbook asks nobody. */
  network: BitcoinNetwork;
}): Promise<Cat21OrderbookResult<{ askSats: number; payTo: string } | null>> {
  try {
    const baseUrl = requireServerFor('orderbook', args.network);
    const res = await axios.get<{ askSats: number; payTo: string } | null>(
      `${baseUrl}/api/v1/asks/cat/${args.catNumber}`
    );
    if (res.data === null) return { ok: true, value: null };
    return { ok: true, value: { askSats: res.data.askSats, payTo: res.data.payTo } };
  } catch (err) {
    return { ok: false, error: mapHttpError(err) };
  }
}
