import type { Cat21BidRejectionReason, VerifyBip322RejectionReason } from 'ordpool-sdk/core';

import { noOrderbookSentence } from '@leather.io/models';

import { BID_IS_KEPT, type BidTries } from './kept-bids';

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
const FEE_TOO_LOW = 'Its network fee is lower than nodes accept.';
const feeTooLow: BidRefusal = {
  status: 400,
  person: `${FEE_TOO_LOW} Choose a higher fee rate, then try again.`,
  agent: `${FEE_TOO_LOW} The same request is refused again; one with a higher fee rate makes a new bid.`,
};
const UNCONFIRMED_FUNDING =
  'The coins that pay for it come from unconfirmed transactions with too many inputs.';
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
  'psbt-duplicate-input': wrongForm,
  'psbt-inputs-below-outputs': wrongForm,
  'psbt-fee-below-minimum': feeTooLow,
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
 * bid is stored, by its code: cat21-indexer 87a68d3, `bids.service.ts`, `bids.controller.ts`,
 * `cat21-session.guard.ts` and `orderbook-errors.ts`. A status alone proves nothing, since
 * `persist-race` is a 400 that comes after the bid was stored, so an answer that is not listed
 * leaves the outcome open.
 * @knipignore -- used in this file; exported for its spec.
 */
export const refusals = {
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
  'funding-too-many-inputs': {
    status: 400,
    person: `${UNCONFIRMED_FUNDING} Try again once they are confirmed.`,
    agent: `${UNCONFIRMED_FUNDING} Send the same request again once they are confirmed.`,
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
  /** Whether the orderbook surely refused this try before it stored the bid. */
  readonly isRefusal: boolean;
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
    this.isRefusal = refusal !== null;
    this.needsNewSignature = code === 'psbt-buyer-input-unspendable';
  }
}

/** Whether a bid is kept after a failed post, so that the same request posts it again. */
export function staysKept(err: unknown): boolean {
  return !(err instanceof BidPostError && err.needsNewSignature);
}

const EARLIER_TRY = 'An earlier try of this bid may be posted.';
const CLOCK_CODE = 'clock-wrong';
/** Why a bid stays here whose session the orderbook would not take, as an agent reads it. */
export const CLOCK_IS_WRONG = `${CLOCK_CODE}: The clock of this computer seems to be wrong, so the bid was not posted. Set the clock and try again.`;

/** A failure before a signed bid leaves, for a bid whose earlier try ended open. */
function afterEarlierTry(err: unknown): Error {
  const text = (err instanceof Error ? err.message : String(err))
    .replace(/nothing was sent|the bid was not posted/u, 'the bid was not posted this time')
    .replace(/\.$/u, '');
  return new Error(`${text}. ${EARLIER_TRY}`, { cause: err });
}

/**
 * The one place that decides whether an earlier try of a signed bid may be posted. What fails
 * before the bid leaves goes through `prepare`, each answer of the orderbook through `send`.
 */
export function createBidAttempt(tries: BidTries) {
  return {
    async prepare<T>(run: () => Promise<T>): Promise<T> {
      try {
        return await run();
      } catch (err) {
        throw tries.open > 0 ? afterEarlierTry(err) : err;
      }
    },
    /** Rejects with a `BidPostError` unless the orderbook took the bid. */
    async send(
      post: () => Promise<{ ok: true } | { ok: false; error: { code: string } }>
    ): Promise<void> {
      const earlierMayBePosted = tries.open > 0;
      tries.open += 1;
      const result = await post();
      if (result.ok) return;
      if (result.error.code === 'no-orderbook') {
        // Nobody was asked, so this try cannot be posted.
        tries.open -= 1;
        throw new Error(noOrderbookSentence, { cause: result.error });
      }
      const failure = new BidPostError(result.error.code, earlierMayBePosted, {
        cause: result.error,
      });
      if (failure.isRefusal) tries.open -= 1;
      throw failure;
    },
    /**
     * Why the bid is not posted a second time after its sign-in was refused. The signed bid
     * has left the wallet, so its outcome counts as open.
     */
    endAfterSignInRefusal(cause: unknown): BidPostError {
      tries.open = Math.max(tries.open, 1);
      return new BidPostError('session-rejected', false, { cause });
    },
  };
}

/** What a person reads when a bid is not posted this time and an earlier try is open. */
export const EARLIER_BID_MAY_BE_POSTED =
  'Your bid could not be posted to the orderbook this time, but an earlier try may be posted. Try again in a moment.';

/** What a person reads when nobody knows whether the orderbook took the bid. */
export const BID_NOT_CONFIRMED =
  'The orderbook did not confirm your bid, so it may or may not be posted. Approve again to post the same bid.';

/** The person's sentence for a bid that may be posted or was refused; null for any other text. */
export function bidPostSentence(text: string): string | null {
  if (text.includes(EARLIER_TRY)) {
    return text.includes(CLOCK_CODE)
      ? "Your computer's clock seems to be wrong, so your bid was not posted this time, but an earlier try may be posted. Set the clock and try again."
      : EARLIER_BID_MAY_BE_POSTED;
  }
  if (text.includes(BID_IS_KEPT)) {
    return BID_NOT_CONFIRMED;
  }
  const code = /([a-z0-9-]+)\. The orderbook did not take the bid/u.exec(text)?.[1];
  if (!isBidRefusalCode(code)) return null;
  const outcome = text.includes(NOT_POSTED_NOW)
    ? 'The orderbook did not take your bid this time, but an earlier try may be posted.'
    : 'The orderbook did not take your bid, so it is not posted.';
  return `${outcome} ${refusals[code].person}`;
}
