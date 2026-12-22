/**
 * HTTP client for the CAT-21 Orderbook (backend2.cat21.space).
 *
 * The extension's `https://backend2.cat21.space/*` host permission
 * exempts these calls from CORS, so the backend's browser-origin
 * allowlist doesn't apply. No call has a time limit of its own.
 *
 * Error mapping is exhaustive on our side: every failure lands in
 * the `Cat21OrderbookErrorCode` union: UI copy renders from codes,
 * never raw HTTP statuses. On 401 the caller is expected to
 * `clearCat21Session` + optionally retry once with a fresh token.
 */
import {
  CAT21_ORDERBOOK_BASE_URL,
  Cat21OrderbookBidError,
  Cat21OrderbookBidErrorCode,
  Cat21OrderbookCreateAskRequest,
  Cat21OrderbookCreateBidRequest,
  Cat21OrderbookError,
  Cat21OrderbookErrorCode,
  Cat21SessionHeaders,
} from './cat21-orderbook.types';

/** An answer with another status than 2xx. */
class OrderbookHttpError extends Error {
  constructor(
    readonly status: number,
    /** The JSON of the body, or its text when it is none. */
    readonly data: unknown
  ) {
    super(`http-${status}`);
    this.name = 'OrderbookHttpError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * One request; resolves with the body of a 2xx answer, read to its end. Any other
 * status throws `OrderbookHttpError`, and no answer, or one that breaks off, an
 * error that reads "Network Error": `fetch` words it differently per browser.
 */
async function request(path: string, init?: RequestInit, baseUrl?: string): Promise<unknown> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${baseUrl ?? CAT21_ORDERBOOK_BASE_URL}${path}`, init);
    text = await response.text();
  } catch (cause) {
    throw new Error('Network Error', { cause });
  }
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // An error page, or no body: the status alone tells.
  }
  if (!response.ok) throw new OrderbookHttpError(response.status, data);
  return data;
}

function jsonPost(body: object, headers: Cat21SessionHeaders): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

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
 * NestJS error bodies carry the rejection code on `message` (string or
 * string[]) or a custom `code` field, depending on the layer that threw.
 */
function rejectionCodes(data: unknown): string[] {
  if (!isRecord(data)) return [];
  const { code, message } = data;
  return [code, ...(Array.isArray(message) ? message : [message])].filter(
    text => typeof text === 'string'
  );
}

function mapHttpError(err: unknown): Cat21OrderbookError {
  if (!(err instanceof OrderbookHttpError)) {
    return { code: 'network-error', detail: err instanceof Error ? err.message : String(err) };
  }
  const { status, data } = err;
  if (status === 401) return { code: 'session-rejected' };
  if (status === 429) return { code: 'rate-limited' };
  // The known ownership codes pass verbatim.
  const candidates = rejectionCodes(data);
  const known = candidates.find(isPassthroughCode);
  if (known) return { code: known };
  return { code: 'rejected', detail: candidates[0] ?? `http-${status}` };
}

/**
 * What a failed ask or bid post says: `refusal`, or `network-error` for a 5xx
 * without a known code, as for no answer. The orderbook may have the post then.
 */
function postFailure<E extends { code: string }>(
  err: unknown,
  refusal: E
): E | { code: 'network-error'; detail: string } {
  const status = err instanceof OrderbookHttpError ? err.status : undefined;
  if (refusal.code !== 'rejected' || status === undefined || status < 500) return refusal;
  return { code: 'network-error', detail: `http-${status}` };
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
  if (!(err instanceof OrderbookHttpError)) {
    return { code: 'network-error', detail: err instanceof Error ? err.message : String(err) };
  }
  const { status, data } = err;
  if (status === 429) return { code: 'rate-limited' };
  // 401 means the session token is missing/expired/invalid: the caller clears
  // it and retries with a fresh one. A 403 (session address != buyer) is a
  // genuine wrong-address, not a stale token, so it falls through to 'rejected'
  // and is NOT retried.
  if (status === 401) return { code: 'session-rejected' };
  const candidates = rejectionCodes(data);
  const known = candidates.find(isBidPassthroughCode);
  if (known) return { code: known };
  return { code: 'rejected', detail: candidates[0] ?? `http-${status}` };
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
  baseUrl?: string;
}): Promise<{ ok: true } | { ok: false; error: Cat21OrderbookBidError }> {
  try {
    await request('/api/v1/bids', jsonPost(args.request, args.headers), args.baseUrl);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: postFailure(err, mapBidHttpError(err)) };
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
  baseUrl?: string;
}): Promise<Cat21OrderbookResult<void>> {
  try {
    await request('/api/v1/asks', jsonPost(args.request, args.headers), args.baseUrl);
    return { ok: true, value: undefined };
  } catch (err) {
    return { ok: false, error: postFailure(err, mapHttpError(err)) };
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
  baseUrl?: string;
}): Promise<Cat21OrderbookResult<void>> {
  try {
    await request(
      `/api/v1/asks/cat/${args.catNumber}`,
      { method: 'DELETE', headers: { ...args.headers } },
      args.baseUrl
    );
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
  baseUrl?: string;
}): Promise<Cat21OrderbookResult<{ askSats: number; payTo: string } | null>> {
  try {
    const ask = await request(`/api/v1/asks/cat/${args.catNumber}`, undefined, args.baseUrl);
    if (ask === null) return { ok: true, value: null };
    if (!isRecord(ask) || typeof ask.askSats !== 'number' || typeof ask.payTo !== 'string') {
      return { ok: false, error: { code: 'rejected', detail: 'not-an-ask' } };
    }
    return { ok: true, value: { askSats: ask.askSats, payTo: ask.payTo } };
  } catch (err) {
    return { ok: false, error: mapHttpError(err) };
  }
}
