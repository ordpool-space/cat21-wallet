import { describe, expect, it } from 'vitest';

import { humanizeCat21Error } from '@app/features/cat21-confirmation/cat21-error-copy';

import {
  BidPostError,
  type BidRefusalCode,
  CLOCK_IS_WRONG,
  bidRefusalOf,
  createBidAttempt,
  isSignInRefusal,
  staysKept,
} from './bid-refusals';
import { SEND_REFUSALS, SendRefusedError } from './send-refusals';
import { LIMITS_UNREADABLE } from './stored-agent-policy';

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
 * The listed refusals that cat21-indexer 87a68d3bf0d4405c51cab590f3425d9eb88b9363 answers
 * before it stores a bid, with their status and what the person and the agent read. Read from its
 * source on 2026-12-27.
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
  'funding-too-many-inputs': [
    400,
    'The coins that pay for it come from unconfirmed transactions with too many inputs. Try again once they are confirmed.',
    'The coins that pay for it come from unconfirmed transactions with too many inputs. Send the same request again once they are confirmed.',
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
  'psbt-duplicate-input': [400, ...FORM],
  'psbt-inputs-below-outputs': [400, ...FORM],
  'psbt-fee-below-minimum': [
    400,
    'Its network fee is lower than nodes accept. Choose a higher fee rate, then try again.',
    'Its network fee is lower than nodes accept. The same request is refused again; one with a higher fee rate makes a new bid.',
  ],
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
function read(error: Error) {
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
    expect(refused.isRefusal).toBe(true);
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
      expect(open.isRefusal).toBe(false);
    }
  });
});

/** What fails before a signed bid leaves: the text, and what the agent reads after an open try. */
const BEFORE_IT_LEAVES: [string, Error, string][] = [
  ['the sign-in', new Error('Wallet is locked'), 'Wallet is locked.'],
  [
    'the clock',
    new Error(CLOCK_IS_WRONG),
    'clock-wrong: The clock of this computer seems to be wrong, so the bid was not posted this time. Set the clock and try again.',
  ],
  [
    'noting a coin that is used',
    new SendRefusedError('coin-already-spent'),
    'This coin is used by a transaction that is still waiting for a block, so the bid was not posted this time. Try again once it is confirmed.',
  ],
  [
    'noting a coin that may be used',
    new SendRefusedError('coin-maybe-spent'),
    'This coin may already be used by an earlier transaction, so the bid was not posted this time. Try again in about 10 minutes.',
  ],
  [
    'noting a coin that is free soon',
    new SendRefusedError('coin-free-soon'),
    'This coin may already be used by an earlier transaction, so the bid was not posted this time. Try again in about 2 minutes.',
  ],
  [
    'reading the notes',
    new SendRefusedError('spent-coins-unreadable'),
    'The wallet could not check which coins are already spent, so the bid was not posted this time. Try again in a moment.',
  ],
  [
    'a lock',
    new SendRefusedError('locked'),
    'The wallet was locked or reloaded after this was signed, so the bid was not posted this time. Start again.',
  ],
  [
    'a change of the account',
    new SendRefusedError('account-changed'),
    'The wallet is on another account now, so the bid was not posted this time. Start again.',
  ],
  [
    'a change of the wallet',
    new SendRefusedError('wallet-changed'),
    'Your wallet was changed in another window, so the bid was not posted this time.',
  ],
  [
    'a change of the network',
    new SendRefusedError('network-changed'),
    'The wallet is on another network now, so the bid was not posted this time. Start again.',
  ],
  [
    'storing',
    new SendRefusedError('storage-failed'),
    'The wallet could not read its own state, so the bid was not posted this time.',
  ],
  [
    'an unknown network',
    new SendRefusedError('network-unknown'),
    'The wallet does not know this network, so the bid was not posted this time.',
  ],
  [
    'reading the bid',
    new SendRefusedError('transaction-unreadable'),
    'The transaction could not be read, so the bid was not posted this time.',
  ],
  [
    'the last look at the limits',
    new SendRefusedError('limits-changed'),
    'The limits for agents were changed or turned off after this was signed, or could not be read, so the bid was not posted this time.',
  ],
  ['the limits', new Error(LIMITS_UNREADABLE), `${LIMITS_UNREADABLE}.`],
];

const answered = {
  refused: () => Promise.resolve({ ok: false as const, error: { code: 'cat-not-found' } }),
  open: () => Promise.resolve({ ok: false as const, error: { code: 'network-error' } }),
};

/** What an agent and a person read of a rejection. */
async function textsOf(step: Promise<unknown>) {
  const err = await step.then(() => null).catch((failure: unknown) => failure);
  if (!(err instanceof Error)) throw new Error('it did not fail');
  return { agent: err.message, person: read(err) };
}

describe('createBidAttempt', () => {
  it.each(BEFORE_IT_LEAVES)('tells of an earlier open try when %s fails', async (_, err, text) => {
    const tries = { open: 0 };
    const attempt = createBidAttempt(tries);
    function fails() {
      return attempt.prepare(() => Promise.reject(err));
    }
    await expect(fails()).rejects.toBe(err);
    await expect(attempt.send(answered.refused)).rejects.toThrow('so it is not posted.');
    await expect(fails()).rejects.toBe(err);
    await expect(attempt.send(answered.open)).rejects.toThrow('may or may not be posted');
    const { agent, person } = await textsOf(fails());
    expect(agent).toBe(`${text} An earlier try of this bid may be posted.`);
    expect(person).toBe(
      err.message === CLOCK_IS_WRONG
        ? "Your computer's clock seems to be wrong, so your bid was not posted this time, but an earlier try may be posted. Set the clock and try again."
        : 'Your bid could not be posted to the orderbook this time, but an earlier try may be posted. Try again in a moment.'
    );
    expect(tries.open).toBe(1);
  });

  it.each([0, 1])('a network without an orderbook says so; %i open tries stay', async open => {
    const tries = { open };
    const sent = createBidAttempt(tries).send(() =>
      Promise.resolve({ ok: false, error: { code: 'no-orderbook' } })
    );
    await expect(sent).rejects.toThrow(new Error('There is no orderbook on this network.'));
    expect(tries.open).toBe(open);
  });

  it('covers every reason not to note a coin of a bid', () => {
    const covered = BEFORE_IT_LEAVES.flatMap(([, err]) =>
      err instanceof SendRefusedError ? [err.reason] : []
    );
    // A bid replaces no transaction.
    expect([...covered, 'replaced-confirmed'].sort()).toEqual([...SEND_REFUSALS].sort());
  });

  it('never tells a bid with an open try as not posted or not sent', async () => {
    const attempt = createBidAttempt({ open: 1 });
    const codes = [...Object.keys(ANSWERS), 'network-error', 'rejected', 'session-rejected'];
    const failures = [
      ...BEFORE_IT_LEAVES.map(
        ([, err]) =>
          () =>
            attempt.prepare(() => Promise.reject(err))
      ),
      ...codes.map(
        code => () => attempt.send(() => Promise.resolve({ ok: false, error: { code } }))
      ),
    ];
    for (const fail of failures) {
      const { agent, person } = await textsOf(fail());
      for (const text of [agent, person]) {
        expect(text).toMatch(/may be posted|may or may not be posted/u);
        expect(text).not.toMatch(/nothing was sent|not posted(?! this time)/iu);
      }
    }
  });

  it('counts a try from before it leaves, and only its own sure refusal takes it back', async () => {
    const tries = { open: 0 };
    const attempt = createBidAttempt(tries);
    const first = attempt.send(() => {
      expect(tries.open).toBe(1);
      return answered.refused();
    });
    await expect(first).rejects.toThrow('so it is not posted.');
    expect(tries.open).toBe(0);
    await expect(attempt.send(answered.open)).rejects.toThrow('may or may not be posted');
    await expect(attempt.send(answered.refused)).rejects.toThrow('an earlier try may be posted.');
    expect(tries.open).toBe(1);
  });

  it('counts a try that is still under way for the next one', async () => {
    const attempt = createBidAttempt({ open: 0 });
    const answers: ((result: { ok: true }) => void)[] = [];
    const first = attempt.send(() => new Promise(resolve => void answers.push(resolve)));
    await expect(attempt.send(answered.refused)).rejects.toThrow('an earlier try may be posted.');
    for (const answer of answers) answer({ ok: true });
    await first;
  });
});

describe('staysKept', () => {
  it('drops a signed bid only when a coin that pays for it is gone', () => {
    const codes = [...Object.keys(ANSWERS), 'network-error', 'rejected', 'session-rejected'];
    const dropped = codes.filter(code => !staysKept(new BidPostError(code, false)));
    expect(dropped).toEqual(['psbt-buyer-input-unspendable']);
    expect(staysKept(new Error('locked'))).toBe(true);
  });
});
