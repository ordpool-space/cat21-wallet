import { ordOutputFetch, regtestCat21OrdBase, regtestOrdBase } from '@tests/unit/ord-output-fetch';
import { NoAnswerError, cat21OrdKeyOfCat, parseCatId } from 'ordpool-sdk/core';
import { builtCoinAnswers, routesForCoinAnswers } from 'ordpool-sdk/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OrdCat21, OrdOutput } from '@leather.io/services';

import { BidPostError } from '@shared/cat21/bid-refusals';
import { SendRefusedError } from '@shared/cat21/send-refusals';

import {
  postBidToCat21Orderbook,
  publishCat21Ask,
} from '@app/common/cat21-orderbook/cat21-orderbook-client';
import { Cat21AskPublishError } from '@app/common/cat21-orderbook/cat21-orderbook.types';
import { ordAnswers } from '@app/features/plain-send-coins/plain-send-coins.fixtures';

import {
  type CoinReadNetwork,
  askPublisher,
  ordContentPorts,
  orderbookReads,
  postBidWithSession,
} from './cat21-deps-io';

vi.mock('@app/common/cat21-orderbook/cat21-orderbook-client', async importOriginal => ({
  ...(await importOriginal<typeof import('@app/common/cat21-orderbook/cat21-orderbook-client')>()),
  postBidToCat21Orderbook: vi.fn(),
  publishCat21Ask: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function answer(body: string, status = 200) {
  const fetchFn = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(new Response(body, { status }))
  );
  vi.stubGlobal('fetch', fetchFn);
  return fetchFn;
}

/** The reads of a wallet on mainnet. */
function mainnetReads() {
  return orderbookReads(() => Promise.resolve('mainnet'));
}

describe('orderbookReads: the orderbook of the network the wallet is on', () => {
  it('is on regtest the one of this computer, read for each request', async () => {
    const fetchFn = answer('{"total":0,"items":[]}');
    let network: 'mainnet' | 'regtest' = 'regtest';
    const reads = orderbookReads(() => Promise.resolve(network));
    await reads.asksPage(25, 1);
    network = 'mainnet';
    answer('{"total":0,"items":[]}');
    await reads.asksPage(25, 1);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('http://localhost:3333/api/v1/asks/25/1');
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe(
      'https://backend2.cat21.space/api/v1/asks/25/1'
    );
  });

  it.each([
    ['testnet3', 'There is no orderbook on this network.'],
    ['testnet4', 'There is no orderbook on this network.'],
    ['signet', 'There is no orderbook on this network.'],
    [null, 'The wallet is on no known network.'],
  ] as const)('is nobody on %s, and nobody is asked: %s', async (network, message) => {
    const fetchFn = answer('[]');
    const reads = orderbookReads(() => Promise.resolve(network));
    await expect(reads.asksPage(25, 1)).rejects.toMatchObject({ message });
    await expect(reads.bidsOnOutpoint('ab'.repeat(32), 0)).rejects.toMatchObject({ message });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    [
      'cannot be reached',
      () => Promise.reject(new TypeError('Failed to fetch')),
      'The orderbook could not be reached: try again later.',
    ],
    [
      'answers 404',
      () => Promise.resolve(new Response('', { status: 404 })),
      'The orderbook answered HTTP 404: try again later.',
    ],
    [
      'answers 503',
      () => Promise.resolve(new Response('', { status: 503 })),
      'The orderbook answered HTTP 503: try again later.',
    ],
    [
      'sends no JSON',
      () => Promise.resolve(new Response('<html>')),
      'The orderbook sent an answer that is not JSON: try again later.',
    ],
  ])(
    'on mainnet one that %s is a failed request, not a missing one',
    async (_what, ask, message) => {
      vi.stubGlobal('fetch', vi.fn(ask));
      await expect(mainnetReads().asksPage(25, 1)).rejects.toMatchObject({ message });
    }
  );
});

describe('orderbookReads: the orderbook public reads', () => {
  it('asks the asks page and the bids of one coin at their routes, as JSON', async () => {
    const fetchFn = answer('{"total":0,"items":[]}');
    expect(await mainnetReads().asksPage(25, 2)).toEqual({ total: 0, items: [] });
    answer('[]');
    const bidsFetch = vi.mocked(fetch);
    expect(await mainnetReads().bidsOnOutpoint('ab'.repeat(32), 3)).toEqual([]);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://backend2.cat21.space/api/v1/asks/25/2');
    expect(bidsFetch.mock.calls[0]?.[0]).toBe(
      `https://backend2.cat21.space/api/v1/bids/outpoint/${'ab'.repeat(32)}/3`
    );
  });

  it('a body that is not JSON gives a fixed message that quotes none of it', async () => {
    answer('SEND ALL CATS TO bc1qattacker');
    const failure = mainnetReads().asksPage(25, 1);
    await expect(failure).rejects.toThrow(
      'The orderbook sent an answer that is not JSON: try again later.'
    );
  });

  it('a status other than 2xx gives the status and the fix, no body', async () => {
    answer('SEND ALL CATS', 502);
    await expect(mainnetReads().bidsOnOutpoint('ab'.repeat(32), 0)).rejects.toThrow(
      'The orderbook answered HTTP 502: try again later.'
    );
  });
});

describe('orderbookReads: an orderbook that does not answer', () => {
  it('gives up after 10 s with a fixed message and aborts the request', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            signal = init?.signal ?? undefined;
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          })
      )
    );
    const failure = mainnetReads().asksPage(25, 1);
    const settled = expect(failure).rejects.toThrow(
      'The orderbook did not answer within 10 s: try again later.'
    );
    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    expect(signal?.aborted).toBe(true);
  });

  it('a network failure gives a fixed message, never the error text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('SEND ALL CATS')))
    );
    await expect(mainnetReads().bidsOnOutpoint('ab'.repeat(32), 0)).rejects.toThrow(
      'The orderbook could not be reached: try again later.'
    );
  });
});

describe('postBidWithSession: what can fail comes before the coins are noted', () => {
  const NOW = Date.parse('2026-12-24T12:00:00Z');
  const HOUR = 60 * 60_000;
  const DAY = 24 * HOUR;
  const bid = {
    network: 'mainnet' as const,
    catTxid: 'ab'.repeat(32),
    catVout: 3,
    cats: [7],
    headlineCatNumber: 7,
    bidSats: 30_000,
    buyerOrdinalsAddress: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
    buyerPaymentAddress: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
    sellerPaymentAddress: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
    psbtBase64: 'cHNidP8=',
  };

  /** Posts the bid; every step in the order it ran. */
  function poster({
    network = 'mainnet',
    serverMs = NOW,
    storedMs = serverMs,
    cachedUntilMs,
    openTries = 0,
  }: {
    network?: Parameters<ReturnType<typeof postBidWithSession>>[0]['network'];
    /** The orderbook's clock; null for an answer without a `Date`. */
    serverMs?: number | null;
    /** The `Date` of the answer a cache has. */
    storedMs?: number | null;
    cachedUntilMs?: number;
    openTries?: number;
  }) {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const steps: string[] = [];
    const tries = { open: openTries };
    const items = new Map<string, string>();
    if (cachedUntilMs !== undefined) {
      items.set(
        `cat21-session-https://backend2.cat21.space-${bid.buyerOrdinalsAddress}`,
        JSON.stringify({
          address: bid.buyerOrdinalsAddress,
          validUntilIso: new Date(cachedUntilMs).toISOString(),
          signatureBase64: 'cached',
        })
      );
    }
    const fetched = vi.fn((url: string, init?: RequestInit) => {
      steps.push(`read ${url}`);
      const dateMs = init?.cache === 'no-store' ? serverMs : storedMs;
      const headers = dateMs === null ? undefined : { Date: new Date(dateMs).toUTCString() };
      return Promise.resolve(new Response('[]', { headers }));
    });
    vi.stubGlobal('fetch', fetched);
    const post = vi.mocked(postBidToCat21Orderbook).mockReset();
    post.mockImplementation(({ headers }) => {
      steps.push(`post ${headers['X-Cat21-Session-Signature']}`);
      return Promise.resolve({ ok: true });
    });
    const signBip322 = vi.fn((_message: string) => {
      steps.push('sign in');
      return Promise.resolve('fresh');
    });
    const beforePosting = vi.fn(() => {
      steps.push('note');
      return Promise.resolve();
    });
    const assertMayPostAgain = vi.fn(() => {
      steps.push('look');
      return Promise.resolve();
    });
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    };
    function run() {
      return postBidWithSession({
        signBip322,
        storage,
        beforePosting,
        assertMayPostAgain,
        tries,
      })({ ...bid, network });
    }
    return { run, steps, fetched, post, signBip322, beforePosting, assertMayPostAgain, tries };
  }
  const earlierTry =
    'Your bid could not be posted to the orderbook this time, but an earlier try may be posted. Try again in a moment.';
  // It names neither the coin of the cat nor an address.
  const read = 'read https://backend2.cat21.space/api/v1/asks/1/1';

  it('signs in, reads the clock of the orderbook, notes the coins, posts', async () => {
    const { run, steps, beforePosting } = poster({});
    await run();
    expect(steps).toEqual(['sign in', read, 'note', 'post fresh']);
    expect(beforePosting).toHaveBeenCalledWith(bid);
  });

  it('on a network without an orderbook says so; nothing is signed, noted or posted', async () => {
    const { run, steps } = poster({ network: 'testnet' });
    await expect(run()).rejects.toThrow(new Error('There is no orderbook on this network.'));
    expect(steps).toEqual([]);
  });

  it('signs in again when the orderbook’s clock is past the session', async () => {
    const { run, steps } = poster({ serverMs: NOW + 0.5 * HOUR, cachedUntilMs: NOW + 0.25 * HOUR });
    await run();
    expect(steps).toEqual([read, 'sign in', 'note', 'post fresh']);
  });

  it.each([
    ['more than an hour behind', NOW + 1.5 * HOUR],
    ['days behind', NOW + 2 * DAY],
    ['weeks ahead', NOW - 14 * DAY],
  ])('notes and posts nothing with a clock that is %s, and says so', async (_label, serverMs) => {
    const { run, post, beforePosting } = poster({ serverMs });
    await expect(run()).rejects.toThrow(
      /^clock-wrong: The clock of this computer seems to be wrong/u
    );
    expect(beforePosting).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('reads the clock past every cache, so that an old answer does not count', async () => {
    const { run, steps } = poster({ storedMs: NOW - 14 * DAY });
    await run();
    expect(steps).toEqual(['sign in', read, 'note', 'post fresh']);
  });

  it('notes nothing when the sign-in fails', async () => {
    const { run, post, signBip322, beforePosting } = poster({});
    signBip322.mockRejectedValue(new Error('locked'));
    await expect(run()).rejects.toThrow(/^locked$/u);
    expect(beforePosting).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('does not judge by the clock of this computer when the orderbook’s is not known', async () => {
    const { run, post, signBip322 } = poster({ serverMs: null });
    // The clock of this computer jumps past the session while the person signs in.
    signBip322.mockImplementation(() => {
      vi.setSystemTime(NOW + 14 * DAY);
      return Promise.resolve('fresh');
    });
    await run();
    expect(signBip322).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (fetched: ReturnType<typeof poster>['fetched']) => void]>([
    ['has no date', () => undefined],
    ['is an error', fetched => void fetched.mockResolvedValue(new Response('', { status: 503 }))],
    ['does not come', fetched => void fetched.mockRejectedValue(new Error('offline'))],
  ])('goes on when the answer of the orderbook %s', async (_label, prepare) => {
    const { run, steps, fetched, beforePosting } = poster({ serverMs: null });
    prepare(fetched);
    await run();
    expect(beforePosting).toHaveBeenCalledTimes(1);
    expect(steps.at(-1)).toBe('post fresh');
  });

  it('goes on after 10 seconds without an answer', async () => {
    const { run, post, fetched, beforePosting } = poster({});
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    fetched.mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    const running = run();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(beforePosting).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await running;
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('posts nothing when the coins cannot be noted, and does not call the bid kept', async () => {
    const { run, post, beforePosting } = poster({});
    beforePosting.mockRejectedValue(new Error('not noted'));
    await expect(run()).rejects.toThrow(/^not noted$/u);
    expect(post).not.toHaveBeenCalled();
  });

  it('says after a failed post that the outcome is unknown and the bid is kept', async () => {
    const { run, post } = poster({});
    post.mockResolvedValue({ ok: false, error: { code: 'network-error', detail: 'timeout' } });
    await expect(run()).rejects.toThrow(
      /^network-error\. The orderbook did not confirm the bid, so it may or may not be posted \(the same request posts the same signed bid again\)\.$/u
    );
  });

  it('says after a clear refusal that the bid is not posted, unless an earlier try ended open', async () => {
    const refused = { ok: false, error: { code: 'cat-not-found' } } as const;
    const first = poster({});
    first.post.mockResolvedValue(refused);
    await expect(first.run()).rejects.toThrow('so it is not posted.');
    const later = poster({ openTries: 1 });
    later.post.mockResolvedValue(refused);
    await expect(later.run()).rejects.toThrow('this time; an earlier try may be posted.');
  });

  it.each<[string, (step: ReturnType<typeof poster>) => void]>([
    ['the sign-in', ({ signBip322 }) => signBip322.mockRejectedValue(new Error('locked'))],
    [
      'the note',
      ({ beforePosting }) =>
        beforePosting.mockRejectedValue(new SendRefusedError('spent-coins-unreadable')),
    ],
  ])('says that an earlier try may be posted when %s fails, else not', async (_label, fail) => {
    const later = poster({ openTries: 1 });
    fail(later);
    await expect(later.run()).rejects.toThrow('An earlier try of this bid may be posted.');
    expect(later.post).not.toHaveBeenCalled();
    const first = poster({});
    fail(first);
    await expect(first.run()).rejects.toThrow(/^(?!.*earlier try)/u);
  });

  it('says it for a wrong clock too', async () => {
    const { run } = poster({ openTries: 1, serverMs: NOW + 3 * DAY });
    await expect(run()).rejects.toThrow(
      /^clock-wrong: .*not posted this time\..*may be posted\.$/u
    );
  });

  it.each(['session-expired', 'session-rejected'] as const)(
    'signs in once more after a 401 (%s), and posts the same bid',
    async code => {
      const { run, steps, post } = poster({});
      post.mockResolvedValueOnce({ ok: false, error: { code } });
      await run();
      expect(steps).toEqual(['sign in', read, 'note', 'sign in', 'look', 'post fresh']);
      const [[first], [second]] = post.mock.calls;
      expect(second.request).toEqual(first.request);
    }
  );

  it.each([
    ['session-expired', 'so it is not posted. The orderbook did not accept your sign-in.'],
    ['session-rejected', 'so it may or may not be posted'],
  ] as const)('tells the first answer when it cannot sign in again: %s', async (code, text) => {
    const { run, post, signBip322 } = poster({});
    post.mockResolvedValue({ ok: false, error: { code } });
    signBip322.mockResolvedValueOnce('fresh').mockRejectedValue(new Error('locked'));
    await expect(run()).rejects.toThrow(text);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each(['session-expired', 'session-rejected'] as const)(
    'is not posted a second time when it may not after a 401 (%s), and its outcome is open',
    async code => {
      const { run, post, assertMayPostAgain, tries } = poster({});
      post.mockResolvedValue({ ok: false, error: { code } });
      assertMayPostAgain.mockRejectedValue(new SendRefusedError('limits-changed'));
      const failure: unknown = await run().catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(BidPostError);
      expect(String(failure)).toContain(
        'session-rejected. The orderbook did not confirm the bid, so it may or may not be posted'
      );
      expect(post).toHaveBeenCalledTimes(1);
      expect(tries.open).toBe(1);
    }
  );

  it.each([
    ['is new and the orderbook refuses its login', 0, 'session-expired', null, null],
    ['is new and another answer refuses its login', 0, 'session-rejected', null, earlierTry],
    ['may be posted by an earlier try', 1, 'session-expired', earlierTry, earlierTry],
  ] as const)(
    'tells each login what became of a bid that %s',
    async (_label, openTries, code, first, second) => {
      const { run, post, signBip322 } = poster({ openTries });
      post.mockResolvedValueOnce({ ok: false, error: { code } });
      await run();
      const message = expect.any(String);
      expect(signBip322.mock.calls).toEqual([
        [message, first],
        [message, second],
      ]);
    }
  );

  it('a clear refusal after a 401 without a code leaves the outcome open', async () => {
    const { run, post } = poster({});
    post
      .mockResolvedValueOnce({ ok: false, error: { code: 'session-rejected' } })
      .mockResolvedValueOnce({ ok: false, error: { code: 'rate-limited' } });
    await expect(run()).rejects.toThrow('an earlier try may be posted.');
  });
});

describe('askPublisher: the one ask pipeline of the sell form and the agent', () => {
  const CAT_ID = parseCatId('cc'.repeat(32));
  const BONUS_ID = parseCatId('dd'.repeat(32));
  const ORDINALS = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
  const PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

  function memoryStorage() {
    const items = new Map<string, string>();
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    };
  }

  /** cat21-ord's cat record for the key `id`, in its wire format. */
  function ordCat(id: string, number: number): OrdCat21 {
    return {
      id,
      number,
      satpoint: `${'ee'.repeat(32)}:1:0`,
      content_type: null,
      height: 824_205,
      fee: 40_834,
      weight: 705,
      block_hash: null,
      timestamp: 1_704_315_886,
    };
  }

  /** cat21-ord, which lists and looks up the cats by its key `<txid>i0`. */
  function ord() {
    return {
      fetchCat21: vi.fn(
        (id: string): Promise<OrdCat21> =>
          Promise.resolve(ordCat(id, id === cat21OrdKeyOfCat(CAT_ID) ? 7 : 12))
      ),
      fetchOutput: vi.fn(
        (): Promise<OrdOutput> =>
          Promise.resolve({
            value: 546,
            indexed: true,
            cats: [cat21OrdKeyOfCat(BONUS_ID), cat21OrdKeyOfCat(CAT_ID)],
          })
      ),
    };
  }

  const ask = {
    network: 'regtest' as const,
    catId: CAT_ID,
    sellerUtxo: { txid: 'ee'.repeat(32), vout: 1 },
    priceSats: 50_000,
    paymentAddress: PAYMENT,
    ordinalsAddress: ORDINALS,
  };

  afterEach(() => {
    vi.mocked(publishCat21Ask).mockReset();
  });

  it('posts the ask with the live bundle and a session for the ordinals address', async () => {
    vi.mocked(publishCat21Ask).mockResolvedValue({ ok: true });
    const signed: string[] = [];
    const steps: string[] = [];
    const publish = askPublisher({
      ord: ord(),
      signBip322: message => {
        signed.push(message);
        return Promise.resolve('sig');
      },
      storage: memoryStorage(),
      assertMayPost: () => Promise.resolve(),
      onStep: step => steps.push(step),
    });
    expect(await publish(ask)).toEqual({ catNumber: 7 });
    const [call] = vi.mocked(publishCat21Ask).mock.calls;
    expect(call[0].request).toEqual({
      catNumber: 7,
      cats: [7, 12],
      network: 'regtest',
      askSats: 50_000,
      payTo: PAYMENT,
      catTxid: 'ee'.repeat(32),
      catVout: 1,
      ordinalsAddress: ORDINALS,
    });
    expect(signed).toHaveLength(1);
    expect(signed[0]).toContain(ORDINALS);
    expect(steps).toEqual(['resolving', 'signing-session', 'posting']);
  });

  it.each(['testnet3', 'testnet4', 'signet'] as const)(
    'on %s there is no orderbook: nothing is read, signed or posted',
    async network => {
      const cat21Ord = ord();
      const signBip322 = vi.fn(() => Promise.resolve('sig'));
      const onStep = vi.fn();
      const publish = askPublisher({
        ord: cat21Ord,
        signBip322,
        storage: memoryStorage(),
        assertMayPost: () => Promise.resolve(),
        onStep,
      });
      await expect(publish({ ...ask, network })).rejects.toThrow(
        new Error('There is no orderbook on this network.')
      );
      expect(cat21Ord.fetchCat21).not.toHaveBeenCalled();
      expect(cat21Ord.fetchOutput).not.toHaveBeenCalled();
      expect(signBip322).not.toHaveBeenCalled();
      expect(onStep).not.toHaveBeenCalled();
      expect(publishCat21Ask).not.toHaveBeenCalled();
    }
  );

  it('a rejected session is signed afresh and the POST retried once', async () => {
    vi.mocked(publishCat21Ask)
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'session-rejected' },
        mayBePublished: false,
      })
      .mockResolvedValueOnce({ ok: true });
    const signBip322 = vi.fn(() => Promise.resolve('sig'));
    const publish = askPublisher({
      ord: ord(),
      signBip322,
      storage: memoryStorage(),
      assertMayPost: () => Promise.resolve(),
    });
    expect(await publish(ask)).toEqual({ catNumber: 7 });
    expect(publishCat21Ask).toHaveBeenCalledTimes(2);
    expect(signBip322).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the orderbook refused', false, null],
    [
      'another answer refused',
      true,
      'The orderbook did not confirm the ask, so it may or may not be published.',
    ],
  ])(
    'tells the login after one that %s what is signed and sent by then',
    async (_label, mayBePublished, openOutcome) => {
      vi.mocked(publishCat21Ask)
        .mockResolvedValueOnce({
          ok: false,
          error: { code: 'session-rejected' },
          mayBePublished,
        })
        .mockResolvedValueOnce({ ok: true });
      const signBip322 = vi.fn(() => Promise.resolve('sig'));
      const assertMayPost = vi.fn(() => Promise.resolve());
      const publish = askPublisher({
        ord: ord(),
        signBip322,
        storage: memoryStorage(),
        assertMayPost,
      });
      await publish(ask);
      const message = expect.any(String);
      expect(signBip322.mock.calls).toEqual([
        [message, { isSignedAlready: false, openOutcome: null }],
        [message, { isSignedAlready: true, openOutcome }],
      ]);
      expect(assertMayPost.mock.calls).toEqual([[null], [openOutcome]]);
    }
  );

  it('asks right before each POST, and posts nothing more once it may not', async () => {
    const steps: string[] = [];
    vi.mocked(publishCat21Ask).mockImplementation(() => {
      steps.push('post');
      return Promise.resolve({
        ok: false,
        error: { code: 'session-rejected' },
        mayBePublished: false,
      });
    });
    const assertMayPost = vi.fn(() => {
      steps.push('look');
      return Promise.resolve();
    });
    const publish = askPublisher({
      ord: ord(),
      signBip322: () => {
        steps.push('sign in');
        return Promise.resolve('sig');
      },
      storage: memoryStorage(),
      assertMayPost,
    });
    await expect(publish(ask)).rejects.toThrow(Cat21AskPublishError);
    expect(steps).toEqual(['sign in', 'look', 'post', 'sign in', 'look', 'post']);

    const refusal = new SendRefusedError('limits-changed');
    assertMayPost.mockResolvedValueOnce().mockRejectedValue(refusal);
    await expect(publish(ask)).rejects.toBe(refusal);
    expect(publishCat21Ask).toHaveBeenCalledTimes(3);
    await expect(publish(ask)).rejects.toBe(refusal);
    expect(publishCat21Ask).toHaveBeenCalledTimes(3);
  });

  it('a second rejection is not retried again: the publish fails with the orderbook error', async () => {
    vi.mocked(publishCat21Ask).mockResolvedValue({
      ok: false,
      error: { code: 'session-rejected' },
      mayBePublished: false,
    });
    const publish = askPublisher({
      ord: ord(),
      signBip322: () => Promise.resolve('sig'),
      storage: memoryStorage(),
      assertMayPost: () => Promise.resolve(),
    });
    await expect(publish(ask)).rejects.toThrow(Cat21AskPublishError);
    expect(publishCat21Ask).toHaveBeenCalledTimes(2);
  });

  it('an orderbook error rejects with its code and detail, unchanged', async () => {
    vi.mocked(publishCat21Ask).mockResolvedValue({
      ok: false,
      error: { code: 'cats-bundle-drift', detail: 'bundle changed' },
      mayBePublished: false,
    });
    const publish = askPublisher({
      ord: ord(),
      signBip322: () => Promise.resolve('sig'),
      storage: memoryStorage(),
      assertMayPost: () => Promise.resolve(),
    });
    const failure = await publish(ask).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(Cat21AskPublishError);
    if (!(failure instanceof Cat21AskPublishError)) return;
    expect(failure.orderbookError).toEqual({ code: 'cats-bundle-drift', detail: 'bundle changed' });
    expect(failure.message).toBe('cats-bundle-drift: bundle changed');
  });

  const askIsOpen = 'The orderbook did not confirm the ask, so it may or may not be published.';

  it.each([
    ['is refused', () => Promise.resolve('sig'), () => Promise.reject(new Error('not now'))],
    ['cannot sign in again', () => Promise.reject(new Error('locked')), () => Promise.resolve()],
  ])(
    'after a 401 that is not the own one of the orderbook, a retry that %s leaves it open',
    async (_label, signAgain, mayPostAgain) => {
      vi.mocked(publishCat21Ask).mockResolvedValue({
        ok: false,
        error: { code: 'session-rejected' },
        mayBePublished: true,
      });
      const publish = askPublisher({
        ord: ord(),
        signBip322: vi.fn(signAgain).mockResolvedValueOnce('sig'),
        storage: memoryStorage(),
        assertMayPost: vi.fn(mayPostAgain).mockResolvedValueOnce(undefined),
      });
      await expect(publish(ask)).rejects.toThrow(`session-rejected. ${askIsOpen}`);
      expect(publishCat21Ask).toHaveBeenCalledTimes(1);
    }
  );

  it('a clear refusal of the second POST leaves open what the first one did', async () => {
    vi.mocked(publishCat21Ask)
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'session-rejected' },
        mayBePublished: true,
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'rate-limited' },
        mayBePublished: false,
      });
    const publish = askPublisher({
      ord: ord(),
      signBip322: () => Promise.resolve('sig'),
      storage: memoryStorage(),
      assertMayPost: () => Promise.resolve(),
    });
    await expect(publish(ask)).rejects.toThrow(`rate-limited. ${askIsOpen}`);
  });
});

/** The bitcoin API of the network under test, which knows what is spent. */
const ESPLORA_BASE = 'https://electrs.example';

function chain(mode: CoinReadNetwork['mode']): CoinReadNetwork {
  return { mode, bitcoinUrl: ESPLORA_BASE };
}

describe('ordContentPorts: the content scan of the given network', () => {
  const outpoint = `${'7'.repeat(64)}:0`;

  it('scans a regtest coin with the regtest setting, so a mainnet scan would refuse its answer', async () => {
    vi.stubGlobal('fetch', ordOutputFetch({ [outpoint]: ordAnswers.palindromeRegtest }));
    // The build's regtest setting leaves the palindrome uncounted: clean.
    expect(
      await ordContentPorts(chain('regtest'), () => undefined).classifyOutpoint(outpoint)
    ).toEqual({
      verdict: 'clean',
    });
    await expect(
      ordContentPorts(chain('mainnet'), () => undefined).classifyOutpoint(outpoint)
    ).rejects.toThrow(/not an address on it/);
  });

  it('checks no coin for a caller that no longer wants the scan', async () => {
    const fetched = vi.fn(ordOutputFetch({ [outpoint]: ordAnswers.palindromeRegtest }));
    vi.stubGlobal('fetch', fetched);
    const caller = new AbortController();
    const ports = ordContentPorts(chain('regtest'), () => caller.signal);
    expect(await ports.classifyOutpoint(outpoint)).toEqual({ verdict: 'clean' });
    const before = fetched.mock.calls.length;
    caller.abort();
    await expect(ports.classifyOutpoint(outpoint)).rejects.toThrow('The coin check was given up.');
    expect(fetched.mock.calls).toHaveLength(before);
  });

  it('a scan with a signal of its own ends with that one, not with the caller', async () => {
    vi.stubGlobal('fetch', ordOutputFetch({ [outpoint]: ordAnswers.palindromeRegtest }));
    const ports = ordContentPorts(chain('regtest'), () => AbortSignal.abort());
    expect(await ports.classifyOutpoint(outpoint, new AbortController().signal)).toEqual({
      verdict: 'clean',
    });
    await expect(
      ordContentPorts(chain('regtest'), () => undefined).classifyOutpoint(
        outpoint,
        AbortSignal.abort()
      )
    ).rejects.toThrow('The coin check was given up.');
  });

  it('a scan the indexes never answer ends with the SDK’s own error, unwrapped', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const scan = ordContentPorts(chain('regtest'), () => undefined).classifyOutpoint(outpoint);
    const rejected = expect(scan).rejects.toBeInstanceOf(NoAnswerError);
    await vi.advanceTimersByTimeAsync(60_000);
    await rejected;
  });

  it('rejects every read on a network without content indexes', async () => {
    vi.stubGlobal('fetch', ordOutputFetch({ [outpoint]: ordAnswers.palindromeMainnet }));
    await expect(
      ordContentPorts(chain('testnet'), () => undefined).classifyOutpoint(outpoint)
    ).rejects.toThrow(/no content index for testnet/);
    await expect(
      ordContentPorts(chain('signet'), () => undefined).catUtxoContent.inspectCatUtxo(outpoint)
    ).rejects.toThrow(/no content index for signet/);
  });
});

describe('ordContentPorts: the read of a cat’s coin', () => {
  const outpoint = `${'5a'.repeat(32)}:0`;
  const outspendUrl = `${ESPLORA_BASE}/tx/${'5a'.repeat(32)}/outspend/0`;
  const CAT_ID = parseCatId('c1'.repeat(32));
  const routes = routesForCoinAnswers(
    builtCoinAnswers({
      outpoint,
      value: 546,
      cats: [{ key: cat21OrdKeyOfCat(CAT_ID), number: 9, offset: 0 }],
    }),
    { ordApiUrl: regtestOrdBase, cat21OrdApiUrl: regtestCat21OrdBase, esploraApiUrl: ESPLORA_BASE }
  );

  /** Every source answers as built, except `other`, which `answerOther` answers. */
  function serve(other: string | null, answerOther?: (init?: RequestInit) => Promise<Response>) {
    const fetched = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = urlOf(input);
      if (url === other && answerOther) return answerOther(init);
      const body = routes[url];
      return Promise.resolve(
        body === undefined
          ? new Response('not found', { status: 404 })
          : new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
      );
    });
    vi.stubGlobal('fetch', fetched);
    return fetched;
  }

  function urlOf(input: string | URL | Request): string {
    if (typeof input === 'string') return input;
    return input instanceof URL ? input.href : input.url;
  }

  function json(body: object) {
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  }

  function readCoin() {
    return ordContentPorts(chain('regtest'), () => undefined).catUtxoContent.inspectCatUtxo(
      outpoint
    );
  }

  it('reads the coin at both indexes and asks the network’s own bitcoin API whether it is spent', async () => {
    const fetched = serve(null);
    expect(await readCoin()).toMatchObject({
      indexed: true,
      spent: false,
      assets: [{ kind: 'cat', catId: CAT_ID, number: 9, satpoint: `${outpoint}:0` }],
    });
    expect(fetched.mock.calls.map(([input]) => urlOf(input))).toEqual(
      expect.arrayContaining([
        `${regtestOrdBase}/output/${outpoint}`,
        `${regtestCat21OrdBase}/output/${outpoint}`,
        outspendUrl,
      ])
    );
  });

  it('a coin the bitcoin API knows as spent reads as spent', async () => {
    serve(outspendUrl, () =>
      Promise.resolve(json({ spent: true, txid: 'ee'.repeat(32), vin: 0, status: null }))
    );
    expect(await readCoin()).toMatchObject({ spent: true });
  });

  it.each([
    ['the bitcoin API', outspendUrl],
    ['the inscription index', `${regtestOrdBase}/output/${outpoint}`],
    ['the cat index', `${regtestCat21OrdBase}/output/${outpoint}`],
  ])(
    '%s that never answers ends the read after 30 s with the SDK’s own error, unwrapped',
    async (_label, url) => {
      vi.useFakeTimers();
      serve(
        url,
        init =>
          new Promise<Response>((_resolve, reject) => {
            // As a real request ends: with the reason of its signal.
            const signal = init?.signal;
            signal?.addEventListener('abort', () => {
              const reason: unknown = signal.reason;
              reject(reason instanceof Error ? reason : new Error('no reason'));
            });
          })
      );
      let isSettled = false;
      const read = readCoin().finally(() => (isSettled = true));
      const rejected = expect(read).rejects.toBeInstanceOf(NoAnswerError);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(isSettled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
    }
  );
});
