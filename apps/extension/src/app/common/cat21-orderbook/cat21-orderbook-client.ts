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

import { type BitcoinNetwork, requireServerFor } from '@leather.io/models';

import {
  Cat21OrderbookBidError,
  Cat21OrderbookBidErrorCode,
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

/**
 * The orderbook's own words. A request a server gave up on (408) or failed at
 * (5xx) keeps the status in front of them: whether it took effect is open.
 */
function rejectionDetail(status: number, message: string | undefined): string {
  if (message === undefined) return `http-${status}`;
  return status === 408 || status >= 500 ? `http-${status}: ${message}` : message;
}

function mapHttpError(err: unknown): Cat21OrderbookError {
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
  return { code: 'rejected', detail: rejectionDetail(status, candidates[0]) };
}

/**
 * Backend bid-rejection codes we surface verbatim; anything else maps
 * to the generic 'rejected' with the raw code in `detail`.
 */
const BID_PASSTHROUGH_CODES: readonly Cat21OrderbookBidErrorCode[] = [
  'network-mismatch',
  'headline-not-in-bundle',
  'bid-below-orderbook-floor',
  'psbt-malformed',
  'psbt-shape-invalid',
  'psbt-input0-mismatch',
  'psbt-output0-mismatch',
  'psbt-output1-mismatch',
  'psbt-output2-mismatch',
  'psbt-price-mismatch',
  'ord-lookup-failed',
  'cat-not-found',
  'cats-bundle-drift',
];

function isBidPassthroughCode(code: string): code is Cat21OrderbookBidErrorCode {
  return (BID_PASSTHROUGH_CODES as readonly string[]).includes(code);
}

function mapBidHttpError(err: unknown): Cat21OrderbookBidError {
  if (!isAxiosError(err) || !err.response) {
    return { code: 'network-error', detail: err instanceof Error ? err.message : String(err) };
  }
  const { status, data } = err.response;
  if (status === 429) return { code: 'rate-limited' };
  // 401 means the session token is missing/expired/invalid: the caller clears
  // it and retries with a fresh one. A 403 (session address != buyer) is a
  // genuine wrong-address, not a stale token, so it falls through to 'rejected'
  // and is NOT retried.
  if (status === 401) return { code: 'session-rejected' };
  const raw = (data ?? {}) as { message?: string | string[]; code?: string };
  const candidates = [
    ...(typeof raw.code === 'string' ? [raw.code] : []),
    ...(typeof raw.message === 'string' ? [raw.message] : []),
    ...(Array.isArray(raw.message) ? raw.message : []),
  ];
  const known = candidates.find(isBidPassthroughCode);
  if (known) return { code: known };
  return { code: 'rejected', detail: rejectionDetail(status, candidates[0]) };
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
}): Promise<Cat21OrderbookResult<void>> {
  try {
    const baseUrl = requireServerFor('orderbook', args.network);
    await axios.post(`${baseUrl}/api/v1/asks`, args.request, {
      headers: { 'Content-Type': 'application/json', ...args.headers },
    });
    return { ok: true, value: undefined };
  } catch (err) {
    return { ok: false, error: mapHttpError(err) };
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
