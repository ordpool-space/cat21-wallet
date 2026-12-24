import { describe, expect, it } from 'vitest';

import { humanizeCat21Error } from '@app/features/cat21-confirmation/cat21-error-copy';

import {
  BidPostError,
  type BidRefusalCode,
  bidRefusalOf,
  isSignInRefusal,
  staysKept,
} from './bid-refusals';

const LATER = 'Try again in a moment; the same request posts the same signed bid.';
const FORM = [
  'It does not have the form the orderbook expects.',
  'It does not have the form the orderbook expects. The same request is refused again.',
] as const;
const SIGN_IN = [
  'The orderbook did not accept your sign-in. Approve again to post the same bid.',
  `The orderbook did not accept your sign-in. ${LATER}`,
] as const;
const NOT_FOUND =
  'The orderbook could not find this cat. It may have moved, or it is not indexed yet.';
const OTHER_NETWORK = 'The wallet and the orderbook are on different networks.';

/**
 * Every refusal that cat21-indexer 0bc71b2 answers before it stores a bid, with its status and
 * what the person and the agent read. Read from its source on 2026-12-24.
 */
const ANSWERS: Record<BidRefusalCode, readonly [status: number, person: string, agent: string]> = {
  'network-mismatch': [400, OTHER_NETWORK, OTHER_NETWORK],
  'bid-below-orderbook-floor': [
    400,
    'It is below the lowest price the orderbook takes. Bid more, then try again.',
    'It is below the lowest price the orderbook takes. The same request is refused again.',
  ],
  'cats-bundle-drift': [
    400,
    'The cats on this coin changed since you opened this screen. Start again.',
    'The cats on this coin changed: read the cat again.',
  ],
  'cat-not-found': [400, NOT_FOUND, NOT_FOUND],
  'psbt-buyer-input-unspendable': [
    400,
    'A coin that pays for it is already spent, or the orderbook does not know it yet. Approve again to bid with another coin.',
    'The same request bids with another coin.',
  ],
  'ord-lookup-failed': [
    400,
    'It could not check the cat just now. Approve again in a moment to post the same bid.',
    LATER,
  ],
  'prevout-fetch-failed': [
    400,
    'It could not check your coins just now. Approve again in a moment to post the same bid.',
    LATER,
  ],
  'rate-limited': [
    429,
    'Too many bids in a short time. Wait a minute, then approve again to post the same bid.',
    'Wait a minute; the same request posts the same signed bid.',
  ],
  'headline-not-in-bundle': [400, ...FORM],
  'psbt-malformed': [400, ...FORM],
  'psbt-shape-invalid': [400, ...FORM],
  'psbt-malformed-bid-psbt': [400, ...FORM],
  'psbt-missing-seller-input': [400, ...FORM],
  'psbt-seller-input-signed': [400, ...FORM],
  'psbt-wrong-postage': [400, ...FORM],
  'psbt-wrong-price': [400, ...FORM],
  'psbt-wrong-price-exact': [400, ...FORM],
  'psbt-wrong-seller-input-value': [400, ...FORM],
  'psbt-sighash-not-all': [400, ...FORM],
  'psbt-sighash-flag-byte-not-all': [400, ...FORM],
  'psbt-buyer-input-unsigned': [400, ...FORM],
  'psbt-missing-seller-payment-output': [400, ...FORM],
  'psbt-payment-output-wrong-address': [400, ...FORM],
  'psbt-cat-output-not-spendable': [400, ...FORM],
  'psbt-cat-output-wrong-address': [400, ...FORM],
  'psbt-change-output-wrong-address': [400, ...FORM],
  'psbt-prevout-missing': [400, ...FORM],
  'psbt-prevout-script-mismatch': [400, ...FORM],
  'psbt-prevout-amount-mismatch': [400, ...FORM],
  'psbt-unsupported-input-type': [400, ...FORM],
  'psbt-signature-missing': [400, ...FORM],
  'psbt-signature-invalid': [400, ...FORM],
  'session-address-mismatch': [403, ...FORM],
  'session-headers-missing': [401, ...SIGN_IN],
  'session-not-a-session-message': [401, ...SIGN_IN],
  'session-malformed-address': [401, ...SIGN_IN],
  'session-malformed-timestamp': [401, ...SIGN_IN],
  'session-expired': [401, ...SIGN_IN],
  'session-too-far-in-future': [401, ...SIGN_IN],
  'session-malformed-signature': [401, ...SIGN_IN],
  'session-unsupported-address-type': [401, ...SIGN_IN],
  'session-invalid-address': [401, ...SIGN_IN],
  'session-signature-does-not-verify': [401, ...SIGN_IN],
};
const answers = Object.entries(ANSWERS);
const OPEN_PERSON =
  'The orderbook did not confirm your bid, so it may or may not be posted. Approve again to post the same bid.';
const OPEN_AGENT =
  'The orderbook did not confirm the bid, so it may or may not be posted (the same request posts the same signed bid again).';

/** What the person reads of a failed post, as the dialog gets it. */
function read(error: BidPostError) {
  return humanizeCat21Error('broadcast-failed', `bid-post-failed: ${error.message}`);
}

describe('a refusal of the orderbook that comes before the bid is stored', () => {
  it.each(answers)('%s', (code, [status, person, agent]) => {
    if (code !== 'rate-limited') {
      expect(bidRefusalOf(status, { code, detail: 'a text of the server' })).toBe(code);
      // The code alone proves nothing.
      for (const other of [200, 400, 401, 403, 404, 500, 503].filter(at => at !== status)) {
        expect(bidRefusalOf(other, { code })).toBeNull();
      }
    }
    const refused = new BidPostError(code, false);
    expect(refused.message).toBe(
      `${code}. The orderbook did not take the bid, so it is not posted. ${agent}`
    );
    expect(read(refused)).toBe(
      `The orderbook did not take your bid, so it is not posted. ${person}`
    );
    expect(refused.mayBePosted).toBe(false);
    expect(isSignInRefusal(code)).toBe(status === 401);
  });

  it.each(answers)('%s after an earlier try that ended open', (code, [, person, agent]) => {
    const refused = new BidPostError(code, true);
    expect(refused.message).toBe(
      `${code}. The orderbook did not take the bid this time; an earlier try may be posted. ${agent}`
    );
    expect(read(refused)).toBe(
      `The orderbook did not take your bid this time, but an earlier try may be posted. ${person}`
    );
    expect(refused.mayBePosted).toBe(true);
  });

  it('is known without a code only for too many requests', () => {
    for (const body of [undefined, '', '<html>', { message: 'ThrottlerException' }]) {
      expect(bidRefusalOf(429, body)).toBe('rate-limited');
      for (const status of [400, 401, 403, 500]) expect(bidRefusalOf(status, body)).toBeNull();
    }
  });
});

describe('an answer that leaves the outcome open', () => {
  it.each<[string, number, unknown]>([
    ['a code that comes after the bid was stored', 400, { code: 'persist-race' }],
    ['a code nobody listed', 400, { code: 'psbt-something-new' }],
    ['a name every object has', 400, { code: 'constructor' }],
    ['the name of the limit of requests with another status', 400, { code: 'rate-limited' }],
    ['the check of the fields, without a code', 400, { message: ['bidSats must be an integer'] }],
    ['a code in the message only', 400, { message: 'cats-bundle-drift' }],
    ['JSON that ends too early', 400, '{"code":"cats-bundle-drift"'],
    ['a code that is no text', 400, { code: ['cats-bundle-drift'] }],
    ['no body', 400, undefined],
    ['null', 400, null],
    ['a full database', 503, { statusCode: 503, message: 'Database busy, try again shortly' }],
  ])('%s', (_label, status, body) => {
    expect(bidRefusalOf(status, body)).toBeNull();
  });

  it.each(['network-error', 'rejected', 'session-rejected'])('is told as open: %s', code => {
    for (const earlier of [false, true]) {
      const open = new BidPostError(code, earlier);
      expect(open.message).toBe(`${code}. ${OPEN_AGENT}`);
      expect(read(open)).toBe(OPEN_PERSON);
      expect(open.mayBePosted).toBe(true);
    }
  });
});

describe('staysKept', () => {
  it('drops a signed bid only when a coin that pays for it is gone', () => {
    const codes = [...Object.keys(ANSWERS), 'network-error', 'rejected', 'session-rejected'];
    const dropped = codes.filter(
      code => !staysKept(new BidPostError(code, false), { bid: '', mayBePosted: false })
    );
    expect(dropped).toEqual(['psbt-buyer-input-unspendable']);
  });

  it('remembers a try that ended open, and nothing of a failure before the post', () => {
    const kept = { bid: '', mayBePosted: false };
    expect(staysKept(new Error('locked'), kept)).toBe(true);
    staysKept(new BidPostError('rate-limited', kept.mayBePosted), kept);
    expect(kept.mayBePosted).toBe(false);
    staysKept(new BidPostError('network-error', kept.mayBePosted), kept);
    staysKept(new BidPostError('cats-bundle-drift', kept.mayBePosted), kept);
    expect(kept.mayBePosted).toBe(true);
  });
});
