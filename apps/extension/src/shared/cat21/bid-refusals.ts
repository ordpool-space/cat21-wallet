import type { Cat21BidRejectionReason, VerifyBip322RejectionReason } from 'ordpool-sdk/core';

import { BID_IS_KEPT, type KeptBid } from './kept-bids';

/** One refusal: the status it comes with, and what is said after "it is not posted". */
interface BidRefusal {
  status: number;
  person: string;
  agent: string;
}

const LATER = 'Try again in a moment; the same request posts the same signed bid.';
const NOT_FOUND =
  'The orderbook could not find this cat. It may have moved, or it is not indexed yet.';
const OTHER_NETWORK = 'The wallet and the orderbook are on different networks.';
const FORM = 'It does not have the form the orderbook expects.';
const wrongForm: BidRefusal = {
  status: 400,
  person: FORM,
  agent: `${FORM} The same request is refused again.`,
};
const signInRefused: BidRefusal = {
  status: 401,
  person: 'The orderbook did not accept your sign-in. Approve again to post the same bid.',
  agent: `The orderbook did not accept your sign-in. ${LATER}`,
};

/** The reasons of the SDK's check of a bid, as the orderbook sends them. */
const checkRefusals: Record<`psbt-${Cat21BidRejectionReason}`, BidRefusal> = {
  'psbt-malformed-bid-psbt': wrongForm,
  'psbt-missing-seller-input': wrongForm,
  'psbt-seller-input-signed': wrongForm,
  'psbt-wrong-postage': wrongForm,
  'psbt-wrong-price': wrongForm,
  'psbt-wrong-price-exact': wrongForm,
  'psbt-wrong-seller-input-value': wrongForm,
  'psbt-sighash-not-all': wrongForm,
  'psbt-sighash-flag-byte-not-all': wrongForm,
  'psbt-buyer-input-unsigned': wrongForm,
  'psbt-missing-seller-payment-output': wrongForm,
  'psbt-payment-output-wrong-address': wrongForm,
  'psbt-cat-output-not-spendable': wrongForm,
  'psbt-cat-output-wrong-address': wrongForm,
  'psbt-change-output-wrong-address': wrongForm,
  'psbt-prevout-missing': wrongForm,
  'psbt-prevout-script-mismatch': wrongForm,
  'psbt-prevout-amount-mismatch': wrongForm,
  'psbt-unsupported-input-type': wrongForm,
  'psbt-signature-missing': wrongForm,
  'psbt-signature-invalid': wrongForm,
};

/** The reasons of the orderbook's check of the sign-in. */
const signInRefusals: Record<`session-${VerifyBip322RejectionReason}`, BidRefusal> = {
  'session-malformed-signature': signInRefused,
  'session-unsupported-address-type': signInRefused,
  'session-invalid-address': signInRefused,
  'session-signature-does-not-verify': signInRefused,
};

/**
 * Every answer of the orderbook to a bid (`POST /api/v1/bids`) that comes surely before the
 * bid is stored, by its code: cat21-indexer 0bc71b2, `bids.service.ts`, `bids.controller.ts`,
 * `cat21-session.guard.ts` and `orderbook-errors.ts`. A status alone proves nothing, since
 * `persist-race` is a 400 that comes after the bid was stored, so an answer that is not listed
 * leaves the outcome open.
 */
const refusals = {
  'bid-below-orderbook-floor': {
    status: 400,
    person: 'It is below the lowest price the orderbook takes. Bid more, then try again.',
    agent: 'It is below the lowest price the orderbook takes. The same request is refused again.',
  },
  'cats-bundle-drift': {
    status: 400,
    person: 'The cats on this coin changed since you opened this screen. Start again.',
    agent: 'The cats on this coin changed: read the cat again.',
  },
  'cat-not-found': { status: 400, person: NOT_FOUND, agent: NOT_FOUND },
  'psbt-buyer-input-unspendable': {
    status: 400,
    person:
      'A coin that pays for it is already spent, or the orderbook does not know it yet. Approve again to bid with another coin.',
    agent: 'The same request bids with another coin.',
  },
  'network-mismatch': { status: 400, person: OTHER_NETWORK, agent: OTHER_NETWORK },
  'ord-lookup-failed': {
    status: 400,
    person: 'It could not check the cat just now. Approve again in a moment to post the same bid.',
    agent: LATER,
  },
  'prevout-fetch-failed': {
    status: 400,
    person:
      'It could not check your coins just now. Approve again in a moment to post the same bid.',
    agent: LATER,
  },
  'headline-not-in-bundle': wrongForm,
  'psbt-malformed': wrongForm,
  'psbt-shape-invalid': wrongForm,
  ...checkRefusals,
  'session-address-mismatch': { ...wrongForm, status: 403 },
  'session-headers-missing': signInRefused,
  'session-not-a-session-message': signInRefused,
  'session-malformed-address': signInRefused,
  'session-malformed-timestamp': signInRefused,
  'session-expired': signInRefused,
  'session-too-far-in-future': signInRefused,
  ...signInRefusals,
  // The limit of requests answers without a code, before anything else is looked at.
  'rate-limited': {
    status: 429,
    person:
      'Too many bids in a short time. Wait a minute, then approve again to post the same bid.',
    agent: 'Wait a minute; the same request posts the same signed bid.',
  },
} satisfies Record<string, BidRefusal>;

export type BidRefusalCode = keyof typeof refusals;

function isBidRefusalCode(code: unknown): code is BidRefusalCode {
  return typeof code === 'string' && Object.hasOwn(refusals, code);
}

/** The refusal an answer surely is, from its status and its body; null when that is not sure. */
export function bidRefusalOf(status: number, body: unknown): BidRefusalCode | null {
  if (status === refusals['rate-limited'].status) return 'rate-limited';
  const code = typeof body === 'object' && body !== null && 'code' in body ? body.code : null;
  return isBidRefusalCode(code) && refusals[code].status === status ? code : null;
}

/** Whether an answer refused the sign-in (any 401), which a new one can change. */
export function isSignInRefusal(code: string): boolean {
  if (code === 'session-rejected') return true;
  return isBidRefusalCode(code) && refusals[code].status === signInRefused.status;
}

const NOT_POSTED = 'The orderbook did not take the bid, so it is not posted.';
const NOT_POSTED_NOW =
  'The orderbook did not take the bid this time; an earlier try may be posted.';

/** A bid the orderbook did not confirm. The code is ours or listed, never the text of a server. */
export class BidPostError extends Error {
  /** Whether this or an earlier try may have reached the orderbook. */
  readonly mayBePosted: boolean;
  /** Whether the signed bid can never be taken, because a coin that pays for it is gone. */
  readonly needsNewSignature: boolean;

  /** `earlierMayBePosted`: an earlier try of the same signed bid ended open. */
  constructor(
    readonly code: string,
    earlierMayBePosted: boolean,
    options?: ErrorOptions
  ) {
    const refusal = isBidRefusalCode(code) ? refusals[code] : null;
    super(
      refusal === null
        ? `${code}. ${BID_IS_KEPT}`
        : `${code}. ${earlierMayBePosted ? NOT_POSTED_NOW : NOT_POSTED} ${refusal.agent}`,
      options
    );
    this.name = 'BidPostError';
    this.mayBePosted = refusal === null || earlierMayBePosted;
    this.needsNewSignature = code === 'psbt-buyer-input-unspendable';
  }
}

/**
 * Whether a bid is kept after a failed post, so that the same request posts the same signed bid
 * and books nothing more. What the failure says of the outcome is remembered with it.
 */
export function staysKept(err: unknown, kept: KeptBid<unknown>): boolean {
  if (!(err instanceof BidPostError)) return true;
  kept.mayBePosted = err.mayBePosted;
  return !err.needsNewSignature;
}

/** The person's sentence for a text of `BidPostError`; null for any other text. */
export function bidPostSentence(text: string): string | null {
  if (text.includes(BID_IS_KEPT)) {
    return 'The orderbook did not confirm your bid, so it may or may not be posted. Approve again to post the same bid.';
  }
  const code = /([a-z0-9-]+)\. The orderbook did not take the bid/u.exec(text)?.[1];
  if (!isBidRefusalCode(code)) return null;
  const outcome = text.includes(NOT_POSTED_NOW)
    ? 'The orderbook did not take your bid this time, but an earlier try may be posted.'
    : 'The orderbook did not take your bid, so it is not posted.';
  return `${outcome} ${refusals[code].person}`;
}
