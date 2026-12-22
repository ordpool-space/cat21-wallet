/**
 * Types + constants for the wallet's CAT-21 Orderbook client (Path 2,
 * in-wallet sell flow).
 *
 * The orderbook is served by cat21-indexer at
 * backend2.cat21.space. The wallet publishes asks the same way
 * cat21.space does, so wallet-originated and site-originated asks
 * are indistinguishable on the orderbook:
 *
 *   - Auth: session-token headers, from a BIP-322 signature (ordinals /
 *     taproot key) over the SDK's canonical session message. One
 *     signature authorises mutations for up to 24 h; no per-ask
 *     signature (the backend re-verifies ownership against cat21-ord
 *     on every POST and assigns `signedAt` server-side).
 *   - Transport: plain HTTPS JSON. The extension bypasses CORS via
 *     the `https://backend2.cat21.space/*` host permission, so the
 *     backend's browser-origin allowlist (cat21.space, ordpool.space)
 *     does not apply to us.
 *
 * Mirrors (do not drift):
 *   - DTO: cat21-indexer backend/src/modules/asks/create-ask.dto.ts
 *   - Guard: cat21-indexer backend/src/modules/shared/cat21-session.guard.ts
 *   - Site client: cat21-indexer frontend/src/app/shared/cat21-ask.service.ts
 */
import type { SpentCoinRefusal } from '@shared/cat21/spent-coin-refusals';

/** The orderbook backend. Same instance cat21.space talks to. */
export const CAT21_ORDERBOOK_BASE_URL = 'https://backend2.cat21.space';

/**
 * POST /api/v1/asks request body, field-for-field mirror of the
 * backend's CreateAskDto. The backend cross-checks every claim
 * against cat21-ord (current owner, live cats bundle, outpoint), so
 * a stale or dishonest body is rejected, never trusted.
 */
export interface Cat21OrderbookCreateAskRequest {
  /** Headline cat number; must be a member of `cats`. */
  catNumber: number;
  /** Every cat number on the UTXO, ascending. Backend re-derives + rejects drift. */
  cats: number[];
  /** Network tag ('mainnet', ADR-7 wallet). */
  network: string;
  /** Ask price in sats. 1 .. MAX_ASK_SATS. */
  askSats: number;
  /** Seller's payment address (proceeds land here). */
  payTo: string;
  /** Cat UTXO txid, lowercase 64-hex. */
  catTxid: string;
  /** Cat UTXO vout. */
  catVout: number;
  /** Seller's ordinals address; must match the session-token address. */
  ordinalsAddress: string;
}

/**
 * POST /api/v1/bids request body, field-for-field mirror of the
 * backend's CreateBidDto. UNAUTHENTICATED: the buyer's SIGHASH_ALL
 * signatures on the PSBT's inputs 1..N ARE the auth, so no session
 * token. The backend re-parses the PSBT and cross-checks every claim
 * (outpoint, output addresses, price, cats bundle vs ord); a
 * dishonest body is rejected, never trusted.
 *
 * Mirrors: cat21-indexer backend/src/modules/bids/dto/create-bid.dto.ts.
 */
export interface Cat21OrderbookCreateBidRequest {
  /** Bitcoin network the bid targets. Must match the backend deployment. */
  network: 'mainnet' | 'testnet3' | 'testnet4' | 'signet' | 'regtest';
  /** Cat UTXO txid the PSBT input 0 targets. Lowercase 64-hex. */
  catTxid: string;
  /** vout of the cat UTXO. */
  catVout: number;
  /** Cats on the UTXO (buyer-observed snapshot). 546-sat UTXO ⇒ one cat. */
  cats: number[];
  /** Headline cat number for display; member of `cats`. */
  headlineCatNumber: number;
  /** Bid price in sats (what the seller receives). 1 .. MAX_ASK_SATS. */
  bidSats: number;
  /** Buyer's ordinals address: the cat lands here (output 0). Buyer identity. */
  buyerOrdinalsAddress: string;
  /** Buyer's payment address: the change output (output 2). */
  buyerPaymentAddress: string;
  /** Seller's payout address (output 1); baked into the signed PSBT. */
  sellerPaymentAddress: string;
  /** Buyer's half-signed bid PSBT, base64. Input 0 unsigned (seller signs). */
  psbtBase64: string;
}

/**
 * Bid-mutation error taxonomy. The bid POST is session-guarded (a
 * BIP-322 session token proving control of the buyer's ordinals
 * address), so a 401 maps to `session-rejected`, the same as the
 * session-guarded ask DELETE. Superset of the backend's bid
 * rejection codes plus transport failures. UI copy maps from these.
 */
export type Cat21OrderbookBidErrorCode =
  /** Backend PSBT / bundle / price cross-check failures (400-class codes). */
  | 'network-mismatch'
  | 'headline-not-in-bundle'
  | 'bid-below-orderbook-floor'
  | 'psbt-malformed'
  | 'psbt-shape-invalid'
  | 'psbt-input0-mismatch'
  | 'psbt-output0-mismatch'
  | 'psbt-output1-mismatch'
  | 'psbt-output2-mismatch'
  | 'psbt-price-mismatch'
  | 'ord-lookup-failed'
  | 'cat-not-found'
  | 'cats-bundle-drift'
  /** 429: rate limited (5 bid posts/min/IP). */
  | 'rate-limited'
  /** 401: the session token is missing, expired or invalid; re-sign and retry. */
  | 'session-rejected'
  /** Anything else the backend rejected (bad DTO, unknown code, 403 address mismatch). */
  | 'rejected'
  /** No answer, or a 5xx without a known code: the orderbook may have the bid all the same. */
  | 'network-error';

/** What `network-error` says of a posted ask or bid: nobody can tell whether the orderbook has it. */
export const ASK_MAYBE_POSTED =
  'It is not certain that your ask reached the orderbook. Try again in 10 minutes.';
export const BID_MAYBE_POSTED =
  'It is not certain that your bid reached the orderbook. Try again in 10 minutes.';

/** Why the wallet itself held an ask back, by its refusal of the cat's coin: one text for agent, popup and sell form. */
export const ASK_NOT_POSTED = {
  'coin-already-spent':
    "This cat's coin was spent by another transaction, so your ask was not published.",
  'coin-maybe-spent':
    "This cat's coin may have been spent by another transaction, so your ask was not published. Try again in 10 minutes.",
  'spent-coins-unreadable':
    'The wallet could not check which coins are already spent, so your ask was not published.',
} as const satisfies Record<SpentCoinRefusal, string>;

/** `<code>: <detail>` of a failed post, with `maybePosted` when the orderbook may have it. */
export function postFailureText(
  { code, detail }: { code: string; detail?: string },
  maybePosted: string
): string {
  const text = detail ? `${code}: ${detail}` : code;
  return code === 'network-error' ? `${text}. ${maybePosted}` : text;
}

export interface Cat21OrderbookBidError {
  code: Cat21OrderbookBidErrorCode;
  /** Human-readable detail for logs; UI renders from `code`. */
  detail?: string;
}

/**
 * The three session-token headers the Cat21SessionGuard requires on
 * every mutation (POST + DELETE). Values come from
 * `getOrCreateCat21Session`.
 */
export interface Cat21SessionHeaders {
  'X-Cat21-Session-Address': string;
  'X-Cat21-Session-Valid-Until': string;
  'X-Cat21-Session-Signature': string;
}

/** Cached session-token entry (localStorage, keyed per address). */
export interface CachedCat21Session {
  address: string;
  validUntilIso: string;
  /** Base64 BIP-322 signature over the canonical session message. */
  signatureBase64: string;
}

/**
 * Client-side error taxonomy for Orderbook mutations. Superset of the
 * backend's rejection codes plus transport-level failures. UI copy
 * maps from these; never from raw HTTP statuses.
 */
export type Cat21OrderbookErrorCode =
  /** 401: session token rejected; cache is cleared, caller may retry once. */
  | 'session-rejected'
  /** Backend ownership/bundle cross-check failed (422-class codes). */
  | 'not-current-owner'
  | 'cats-bundle-drift'
  | 'outpoint-mismatch'
  | 'cat-not-found'
  | 'network-mismatch'
  /** 429: rate limited (5 mutations/min/IP). */
  | 'rate-limited'
  /** Anything else the backend rejected (bad DTO, unknown code). */
  | 'rejected'
  /** Fetch failed / backend unreachable; for a posted ask also a 5xx without a known code. */
  | 'network-error'
  /** The wallet's own refusals (`ASK_NOT_POSTED`): nothing was posted. */
  | keyof typeof ASK_NOT_POSTED
  /** The sell form's word for `network-error` of the post itself: the orderbook may have the ask. */
  | 'maybe-posted';

export interface Cat21OrderbookError {
  code: Cat21OrderbookErrorCode;
  /** Human-readable detail for logs; UI renders from `code`. */
  detail?: string;
}

/** An ask that is not on the orderbook, or may not be, carrying its mapped error. */
export class Cat21AskPublishError extends Error {
  constructor(readonly orderbookError: Cat21OrderbookError) {
    super(postFailureText(orderbookError, ASK_MAYBE_POSTED));
    this.name = 'Cat21AskPublishError';
  }
}

/**
 * State machine for the publish flow surfaced in the create-ask
 * confirm UI. Mirrors cat21.space's sell-modal states.
 */
export type Cat21OrderbookPublishState =
  | { step: 'idle' }
  /** Resolving outpoint + cats bundle from cat21-ord. */
  | { step: 'resolving' }
  /** Signing the session message (first mutation in 24 h only). */
  | { step: 'signing-session' }
  /** POST in flight. */
  | { step: 'posting' }
  | { step: 'success'; catNumber: number }
  | { step: 'error'; error: Cat21OrderbookError };
