import { type OutputAnswers, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { selectFunding } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCoinCheckLine } from './coin-check-line';
import { contentIndexEndpoints } from './content-index-endpoints';
import { paymentAddress } from './plain-send-coins.fixtures';

/**
 * Coins are checked a few at a time: `classifyOutpointAt`, the way every cat
 * window, agent call, plain send, signPsbt and fee bump scans its coins, starts
 * at most five checks and keeps the rest in line. `fetch` is stubbed at the IO
 * boundary, so what is counted here are the requests that go out.
 */

vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));

const atOnce = 5;
const checkMs = 60_000;
/** From the start of a silence until the waiting checks end. */
const silenceMs = checkMs + 10_000;

/** What both indexes say about a coin with nothing on it. */
const nothingOnIt: OutputAnswers = {
  ord: {
    address: paymentAddress,
    indexed: true,
    inscriptions: [],
    runes: {},
    sat_ranges: [[5_000_000_100, 5_000_000_103]],
  },
  cat21Ord: {
    address: paymentAddress,
    indexed: true,
    cats: [],
    runes: null,
    sat_ranges: [[5_000_000_100, 5_000_000_103]],
  },
};

const mainnet = contentIndexEndpoints('mainnet');
if (mainnet == null) throw new Error('mainnet has content indexes');
const indexes = mainnet;

function outpointOf(position: number) {
  return `${position.toString(16).padStart(64, '0')}:0`;
}
function outpointsOf(count: number) {
  return Array.from({ length: count }, (_, position) => outpointOf(position + 1));
}

type Reply = 'clean' | 'not found' | 'busy' | 'one index silent' | 'silent';

/**
 * Both indexes behind one `fetch`: every coin is clean unless `replyOf` says
 * otherwise, each answer takes `answerMs`. `silent` never answers and never
 * hears an abort either; `one index silent` is cat21-ord alone.
 */
function indexesThatAnswer(
  outpoints: string[],
  { answerMs = 10, answerMsOf = () => answerMs, replyOf = () => 'clean' }: IndexBehaviour = {}
) {
  const answer = ordOutputFetch(
    Object.fromEntries(outpoints.map(outpoint => [outpoint, nothingOnIt]))
  );
  const started: string[] = [];
  const open = new Map<string, number>();
  let mostOpen = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    const outpoint = url.slice(url.lastIndexOf('/') + 1);
    if (!started.includes(outpoint)) started.push(outpoint);
    open.set(outpoint, (open.get(outpoint) ?? 0) + 1);
    mostOpen = Math.max(mostOpen, open.size);
    const reply = replyOf(outpoint);
    const isCat21Ord = url.startsWith('https://ord.cat21.space/');
    if (reply === 'silent' || (reply === 'one index silent' && isCat21Ord))
      return new Promise<Response>(() => undefined);
    await new Promise(resolve => setTimeout(resolve, answerMsOf(outpoint)));
    const left = (open.get(outpoint) ?? 1) - 1;
    if (left === 0) open.delete(outpoint);
    else open.set(outpoint, left);
    if (reply === 'busy') return new Response('busy', { status: 503 });
    if (reply === 'not found') return new Response('not found', { status: 404 });
    return answer(url);
  });
  return { started, mostOpen: () => mostOpen };
}
interface IndexBehaviour {
  answerMs?: number;
  /** For answers that take a different time each. */
  answerMsOf?(outpoint: string): number;
  replyOf?(outpoint: string): Reply;
}

const unanswered = {
  status: 'rejected',
  reason: new Error('The content index did not answer in time.'),
};

function checkAll(outpoints: string[]) {
  return Promise.allSettled(outpoints.map(outpoint => classifyOutpointAt(outpoint, indexes)));
}

/** Each test has a line of its own, so what one leaves in it reaches no other. */
let classifyOutpointAt: typeof import('./classify-coin').classifyOutpointAt;
let forgetCoinOrder: typeof import('./classify-coin').forgetCoinOrder;
beforeEach(async () => {
  vi.resetModules();
  ({ classifyOutpointAt, forgetCoinOrder } = await import('./classify-coin'));
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('coins are checked a few at a time', () => {
  it('has at most five coins open, checks every one of 100 and keeps their order', async () => {
    const outpoints = outpointsOf(100);
    const index = indexesThatAnswer(outpoints);
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(5_000);
    const answers = await checks;
    expect(index.mostOpen()).toBe(atOnce);
    expect(index.started).toEqual(outpoints);
    expect(answers).toEqual(
      outpoints.map(() => ({ status: 'fulfilled', value: { verdict: 'clean' } }))
    );
  });

  it('counts two scans that run at the same time together', async () => {
    const outpoints = outpointsOf(40);
    const index = indexesThatAnswer(outpoints);
    const scans = Promise.all([checkAll(outpoints.slice(0, 20)), checkAll(outpoints.slice(20))]);
    await vi.advanceTimersByTimeAsync(5_000);
    const answers = (await scans).flat();
    expect(index.mostOpen()).toBe(atOnce);
    expect(index.started).toEqual(outpoints);
    expect(answers.filter(answer => answer.status === 'fulfilled')).toHaveLength(40);
  });

  it('a coin without an answer is rejected for its own caller, and the next takes its place', async () => {
    const outpoints = outpointsOf(20);
    const busy = outpoints.slice(0, atOnce);
    const index = indexesThatAnswer(outpoints, {
      replyOf: outpoint => (busy.includes(outpoint) ? 'busy' : 'clean'),
    });
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(5_000);
    const answers = await checks;
    expect(answers.map(answer => answer.status)).toEqual([
      ...busy.map(() => 'rejected'),
      ...outpoints.slice(atOnce).map(() => 'fulfilled'),
    ]);
    // A coin the index refused is asked for once: the check is not repeated.
    expect(index.started).toEqual(outpoints);
  });

  it('no coin of 100 fails because it waited, however slow the answers are', async () => {
    // The last coins start long after 60 s; their time runs from their start.
    const outpoints = outpointsOf(100);
    indexesThatAnswer(outpoints, { answerMs: 20_000 });
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync((100 / atOnce) * 20_000 + 1_000);
    const answers = await checks;
    expect(answers.filter(answer => answer.status === 'fulfilled')).toHaveLength(100);
  });

  it('coins the index never answers for end after 60 seconds each and give their place back', async () => {
    const outpoints = outpointsOf(30);
    // Four from the start, and the last one once two others had their answers. So
    // checks are finished while each of them runs, and the index is not silent.
    const silent = [...outpoints.slice(1, atOnce), outpoints[atOnce + 1]];
    const index = indexesThatAnswer(outpoints, {
      replyOf: outpoint => (silent.includes(outpoint) ? 'silent' : 'clean'),
    });
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(checkMs - 100);
    expect(index.started).toEqual(outpoints.slice(0, atOnce + 2));
    await vi.advanceTimersByTimeAsync(1_000);
    const answers = await checks;
    expect(answers).toEqual(
      outpoints.map(outpoint =>
        silent.includes(outpoint)
          ? unanswered
          : { status: 'fulfilled', value: { verdict: 'clean' } }
      )
    );
  });

  it('a check that waits is never started once its caller gave up, and the next one starts', async () => {
    const outpoints = outpointsOf(12);
    const givenUp = outpoints.slice(atOnce, 10);
    const index = indexesThatAnswer(outpoints);
    const caller = new AbortController();
    const checks = Promise.allSettled(
      outpoints.map(outpoint =>
        classifyOutpointAt(outpoint, indexes, {
          signal: givenUp.includes(outpoint) ? caller.signal : undefined,
        })
      )
    );
    caller.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    const answers = await checks;
    expect(index.started).toEqual(outpoints.filter(outpoint => !givenUp.includes(outpoint)));
    expect(answers.map(answer => answer.status)).toEqual(
      outpoints.map(outpoint => (givenUp.includes(outpoint) ? 'rejected' : 'fulfilled'))
    );
  });

  it('a check that runs gives its place back once its caller gave up, whether the request ends or not', async () => {
    const outpoints = outpointsOf(10);
    const givenUp = outpoints.slice(0, atOnce);
    const index = indexesThatAnswer(outpoints, {
      replyOf: outpoint => (givenUp.includes(outpoint) ? 'silent' : 'clean'),
    });
    const caller = new AbortController();
    const abandoned = Promise.allSettled(
      givenUp.map(outpoint => classifyOutpointAt(outpoint, indexes, { signal: caller.signal }))
    );
    const wanted = checkAll(outpoints.slice(atOnce));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(index.started).toEqual(givenUp);
    caller.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await abandoned).every(answer => answer.status === 'rejected')).toBe(true);
    expect((await wanted).every(answer => answer.status === 'fulfilled')).toBe(true);
  });

  it.each(['one signal for all', 'a signal for each'])(
    'starts no further check when a caller gives up running and waiting ones together: %s',
    async kind => {
      const outpoints = outpointsOf(20);
      const index = indexesThatAnswer(outpoints);
      const shared = new AbortController();
      const callers = outpoints.map(() =>
        kind === 'one signal for all' ? shared : new AbortController()
      );
      const checks = Promise.allSettled(
        outpoints.map((outpoint, position) =>
          classifyOutpointAt(outpoint, indexes, { signal: callers[position].signal })
        )
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(index.started).toEqual(outpoints.slice(0, atOnce));
      for (const caller of callers) caller.abort();
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await checks).every(answer => answer.status === 'rejected')).toBe(true);
      expect(index.started).toEqual(outpoints.slice(0, atOnce));
    }
  );

  it('ends the request of a check whose caller gave up', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Promise<Response>(() => undefined);
    });
    const caller = new AbortController();
    const check = classifyOutpointAt(outpointOf(1), indexes, { signal: caller.signal });
    const rejected = expect(check).rejects.toThrow('The coin check was given up.');
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();
    await rejected;
    // One request to each index.
    expect(signals.map(signal => signal?.aborted)).toEqual([true, true]);
  });

  it('a check whose caller has already given up starts nothing', async () => {
    const index = indexesThatAnswer(outpointsOf(1));
    await expect(
      classifyOutpointAt(outpointOf(1), indexes, { signal: AbortSignal.abort() })
    ).rejects.toThrow('The coin check was given up.');
    expect(index.started).toEqual([]);
  });
});

describe('coin checks end together when the index is silent', () => {
  it.each<[Reply, number]>([
    ['silent', 35],
    ['silent', 200],
    ['one index silent', 35],
  ])(
    '%s: %s coins are not checked after 70 seconds, not after a minute per five',
    async (reply, count) => {
      const outpoints = outpointsOf(count);
      const index = indexesThatAnswer(outpoints, { replyOf: () => reply });
      const settled = vi.fn();
      const checks = checkAll(outpoints);
      void checks.then(settled);
      await vi.advanceTimersByTimeAsync(silenceMs - 100);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(settled).toHaveBeenCalledWith(outpoints.map(() => unanswered));
      // The next five were tried before the others ended.
      expect(index.started).toEqual(outpoints.slice(0, 2 * atOnce));
    }
  );

  it.each<Reply>(['busy', 'not found'])(
    'a refusal of the index (%s) is an answer, and the coins that wait are checked',
    async refusal => {
      const outpoints = outpointsOf(30);
      const silent = outpoints.slice(0, atOnce - 1);
      const index = indexesThatAnswer(outpoints, {
        answerMs: 10_000,
        replyOf: outpoint => (silent.includes(outpoint) ? 'silent' : refusal),
      });
      const checks = checkAll(outpoints);
      await vi.advanceTimersByTimeAsync(3 * checkMs);
      const answers = await checks;
      expect(index.started).toEqual(outpoints);
      expect(answers.slice(0, silent.length)).toEqual(silent.map(() => unanswered));
      for (const answer of answers.slice(silent.length)) {
        expect(answer.status).toBe('rejected');
        expect(answer).not.toEqual(unanswered);
      }
    }
  );

  it('a slow index that still answers ends none of 100 coins', async () => {
    const outpoints = outpointsOf(100);
    indexesThatAnswer(outpoints, { answerMs: checkMs - 1_000 });
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync((100 / atOnce) * checkMs);
    const answers = await checks;
    expect(answers.filter(answer => answer.status === 'fulfilled')).toHaveLength(100);
  });

  it('a new try right after it is checked as if nothing had been silent', async () => {
    const outpoints = outpointsOf(35);
    indexesThatAnswer(outpoints, { replyOf: () => 'silent' });
    const silence = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(silenceMs);
    await silence;
    const index = indexesThatAnswer(outpoints);
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await checks).filter(answer => answer.status === 'fulfilled')).toHaveLength(35);
    // First those nobody asked about, last those that had the most time.
    expect(index.started).toEqual([
      ...outpoints.slice(10),
      ...outpoints.slice(5, 10),
      ...outpoints.slice(0, 5),
    ]);
  });

  it('a new try has its whole time while checks of the one before still run', async () => {
    const all = outpointsOf(40);
    indexesThatAnswer(all, { replyOf: () => 'silent' });
    void checkAll(all.slice(0, 7));
    await vi.advanceTimersByTimeAsync(checkMs + 5_000);
    // Three places are free, so these run at once, and past the silence at 70 s.
    void checkAll(all.slice(7, 10));
    await vi.advanceTimersByTimeAsync(35_000);

    const settled = vi.fn();
    void checkAll(all.slice(10)).then(settled);
    // The three run out at 125 s and end nothing of the new try, begun at 100 s.
    await vi.advanceTimersByTimeAsync(silenceMs - 100);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(settled).toHaveBeenCalledWith(all.slice(10).map(() => unanswered));
  });

  it('a check its caller gave up is no answer: the coins that wait end all the same', async () => {
    const outpoints = outpointsOf(30);
    const index = indexesThatAnswer(outpoints, { replyOf: () => 'silent' });
    const caller = new AbortController();
    const checks = Promise.allSettled(
      outpoints.map((outpoint, position) =>
        classifyOutpointAt(outpoint, indexes, {
          signal: position === 0 ? caller.signal : undefined,
        })
      )
    );
    await vi.advanceTimersByTimeAsync(30_000);
    caller.abort();
    await vi.advanceTimersByTimeAsync(silenceMs - 30_000 + 100);
    const answers = await checks;
    expect(answers.slice(1)).toEqual(outpoints.slice(1).map(() => unanswered));
    // Five, the one in the place given back, and four in the places at 60 s.
    expect(index.started).toEqual(outpoints.slice(0, 10));
  });

  it('checks their caller gave up are no silence: the coins that wait are checked', async () => {
    const outpoints = outpointsOf(30);
    const givenUp = outpoints.slice(0, atOnce);
    indexesThatAnswer(outpoints, {
      replyOf: outpoint => (givenUp.includes(outpoint) ? 'silent' : 'clean'),
    });
    const caller = new AbortController();
    const abandoned = Promise.allSettled(
      givenUp.map(outpoint => classifyOutpointAt(outpoint, indexes, { signal: caller.signal }))
    );
    const checks = checkAll(outpoints.slice(atOnce));
    await vi.advanceTimersByTimeAsync(checkMs - 100);
    caller.abort();
    await abandoned;
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await checks).every(answer => answer.status === 'fulfilled')).toBe(true);
  });

  it('a check that joined before the 60 seconds were over ends with the others', async () => {
    const outpoints = outpointsOf(20);
    indexesThatAnswer([...outpoints, outpointOf(99)], { replyOf: () => 'silent' });
    void checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(checkMs - 1_000);
    const late = expect(classifyOutpointAt(outpointOf(99), indexes)).rejects.toThrow(
      unanswered.reason
    );
    await vi.advanceTimersByTimeAsync(silenceMs - checkMs + 1_000);
    await late;
    indexesThatAnswer([outpointOf(99)]);
    const again = classifyOutpointAt(outpointOf(99), indexes);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await again).toEqual({ verdict: 'clean' });
  });

  it('checks that join in the last 10 seconds are a try of their own', async () => {
    const outpoints = outpointsOf(50);
    const silent = outpoints.slice(0, 20);
    indexesThatAnswer(outpoints, {
      replyOf: outpoint => (silent.includes(outpoint) ? 'silent' : 'clean'),
    });
    const first = checkAll(silent);
    await vi.advanceTimersByTimeAsync(silenceMs - 100);
    const late = checkAll(outpoints.slice(20));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first).toEqual(silent.map(() => unanswered));
    expect((await late).every(answer => answer.status === 'fulfilled')).toBe(true);
  });

  it('one that starts during the last 10 seconds is not ended by them, nor by the next silence', async () => {
    const all = outpointsOf(7);
    const late = all[6];
    indexesThatAnswer(all, {
      answerMs: 13_000,
      replyOf: outpoint => (outpoint === late ? 'clean' : 'silent'),
    });
    // One runs out at 60 s and four at 65 s, while the sixth is the last try.
    void checkAll(all.slice(0, 1));
    await vi.advanceTimersByTimeAsync(5_000);
    void checkAll(all.slice(1, 6));
    await vi.advanceTimersByTimeAsync(57_000);
    const answer = checkAll([late]);
    // It gets a place at 65 s and has its answer at 78 s.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await answer).toEqual([{ status: 'fulfilled', value: { verdict: 'clean' } }]);
  });

  it('one answer in the last 10 seconds lets all others go on', async () => {
    const outpoints = outpointsOf(20);
    const [hanging, good] = [outpoints.slice(0, 5), outpoints.slice(5)];
    indexesThatAnswer(outpoints, {
      replyOf: outpoint => (hanging.includes(outpoint) ? 'silent' : 'clean'),
      answerMsOf: outpoint => (outpoint === good[0] ? 1_000 : 12_000),
    });
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(2 * checkMs);
    expect((await checks).slice(5).every(answer => answer.status === 'fulfilled')).toBe(true);
  });
});

/**
 * Checks the coins, and as a person does with "Retry" those without an answer
 * again, until all of `wanted` have one. Gives the number of tries.
 */
async function triesUntilAnswered(outpoints: string[], wanted: string[]) {
  let open = outpoints;
  for (let tries = 1; tries <= 10; tries++) {
    const asked = open;
    const checks = checkAll(asked);
    await vi.advanceTimersByTimeAsync(5 * checkMs);
    const answers = await checks;
    open = asked.filter((_, at) => answers[at].status === 'rejected');
    if (!wanted.some(outpoint => open.includes(outpoint))) return tries;
  }
  return null;
}

describe('coins that hang do not keep the others from their check', () => {
  it('five hang in front and ten good ones have their answers in the same try', async () => {
    const outpoints = outpointsOf(15);
    const hanging = outpoints.slice(0, 5);
    indexesThatAnswer(outpoints, {
      replyOf: outpoint => (hanging.includes(outpoint) ? 'silent' : 'clean'),
    });
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(checkMs + 1_000);
    expect(await checks).toEqual(
      outpoints.map(outpoint =>
        hanging.includes(outpoint)
          ? unanswered
          : { status: 'fulfilled', value: { verdict: 'clean' } }
      )
    );
  });

  it('one hangs, and 30 good ones that join shortly before its time is over have their answers', async () => {
    const outpoints = outpointsOf(31);
    const [hanging, ...good] = outpoints;
    indexesThatAnswer(outpoints, {
      answerMs: 1_000,
      replyOf: outpoint => (outpoint === hanging ? 'silent' : 'clean'),
    });
    void checkAll([hanging]);
    await vi.advanceTimersByTimeAsync(checkMs - 500);
    const checks = checkAll(good);
    await vi.advanceTimersByTimeAsync(checkMs);
    expect((await checks).filter(answer => answer.status === 'fulfilled')).toHaveLength(30);
  });

  it('one hangs and each answer takes 25 seconds: good ones that join at 50 seconds are checked at the second try', async () => {
    const [hanging, ...good] = outpointsOf(35);
    indexesThatAnswer([hanging, ...good], {
      answerMs: 25_000,
      replyOf: outpoint => (outpoint === hanging ? 'silent' : 'clean'),
    });
    void checkAll([hanging]);
    await vi.advanceTimersByTimeAsync(50_000);
    const first = checkAll(good);
    await vi.advanceTimersByTimeAsync(5 * checkMs);
    expect(await first).toEqual(good.map(() => unanswered));
    const second = checkAll(good);
    await vi.advanceTimersByTimeAsync(5 * checkMs);
    expect((await second).filter(answer => answer.status === 'fulfilled')).toHaveLength(34);
  });

  it.each([
    { hangingCoins: 5, answerMs: 10, tries: 1 },
    { hangingCoins: 10, answerMs: 10, tries: 2 },
    { hangingCoins: 12, answerMs: 10, tries: 2 },
    { hangingCoins: 20, answerMs: 10, tries: 3 },
    // An answer takes longer than the 10 seconds after a silence.
    { hangingCoins: 5, answerMs: 12_000, tries: 2 },
    { hangingCoins: 12, answerMs: 12_000, tries: 2 },
  ])(
    '$hangingCoins hang in front, answers take $answerMs ms: ten good ones are checked in $tries tries',
    async ({ hangingCoins, answerMs, tries }) => {
      const outpoints = outpointsOf(hangingCoins + 10);
      const hanging = outpoints.slice(0, hangingCoins);
      indexesThatAnswer(outpoints, {
        answerMs,
        replyOf: outpoint => (hanging.includes(outpoint) ? 'silent' : 'clean'),
      });
      expect(await triesUntilAnswered(outpoints, outpoints.slice(hangingCoins))).toBe(tries);
    }
  );

  it('a coin that hung waits behind all others, also those that join later, and has its turn', async () => {
    const outpoints = outpointsOf(20);
    const [hung, ...others] = outpoints;
    indexesThatAnswer(outpoints, {
      replyOf: outpoint => (outpoint === hung ? 'silent' : 'clean'),
    });
    const first = checkAll([hung]);
    await vi.advanceTimersByTimeAsync(checkMs);
    expect(await first).toEqual([unanswered]);

    const index = indexesThatAnswer(outpoints, { answerMs: 1_000 });
    const checks = checkAll([...others.slice(0, 5), hung, ...others.slice(5, 10)]);
    await vi.advanceTimersByTimeAsync(500);
    const joined = checkAll(others.slice(10));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(index.started).toEqual([...others, hung]);
    expect((await checks)[5]).toEqual({ status: 'fulfilled', value: { verdict: 'clean' } });
    await joined;
  });

  it('a coin that hung is checked at once when no other one waits', async () => {
    indexesThatAnswer([outpointOf(1)], { replyOf: () => 'silent' });
    const first = checkAll([outpointOf(1)]);
    await vi.advanceTimersByTimeAsync(checkMs);
    await first;
    const index = indexesThatAnswer([outpointOf(1)]);
    const again = checkAll([outpointOf(1)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(index.started).toEqual([outpointOf(1)]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await again).toEqual([{ status: 'fulfilled', value: { verdict: 'clean' } }]);
  });

  /** Five coins hang once; the order the next try of `outpoints` asks in. */
  async function orderAfterFiveHung(
    outpoints: string[],
    { before = () => Promise.resolve(), at = indexes }: AfterFiveHung = {}
  ) {
    indexesThatAnswer(outpoints, { replyOf: () => 'silent' });
    const first = checkAll(outpoints.slice(0, 5));
    await vi.advanceTimersByTimeAsync(checkMs);
    await first;
    await before();
    const index = indexesThatAnswer(outpoints);
    const next = Promise.allSettled(outpoints.map(outpoint => classifyOutpointAt(outpoint, at)));
    await vi.advanceTimersByTimeAsync(5_000);
    await next;
    return index.started;
  }
  interface AfterFiveHung {
    before?(): Promise<unknown>;
    at?: typeof indexes;
  }

  it('is back in its place once it had an answer, also a refusal', async () => {
    const outpoints = outpointsOf(12);
    const [hung, others] = [outpoints.slice(0, 5), outpoints.slice(5)];
    expect(await orderAfterFiveHung(outpoints)).toEqual([...others, ...hung]);
    for (const reply of ['clean', 'busy'] as const) {
      const order = await orderAfterFiveHung(outpoints, {
        async before() {
          indexesThatAnswer(outpoints, { replyOf: () => reply });
          const answered = checkAll(hung);
          await vi.advanceTimersByTimeAsync(1_000);
          await answered;
        },
      });
      expect(order, reply).toEqual(outpoints);
    }
  });

  it('keeps its place when the order was forgotten while its check ran', async () => {
    const outpoints = outpointsOf(22);
    indexesThatAnswer(outpoints, { replyOf: () => 'silent' });
    // Five have all their time, five are cut short, and two only wait.
    const checks = checkAll(outpoints.slice(0, 12));
    await vi.advanceTimersByTimeAsync(checkMs - 1_000);
    forgetCoinOrder();
    await vi.advanceTimersByTimeAsync(silenceMs);
    expect(await checks).toEqual(outpoints.slice(0, 12).map(() => unanswered));
    const index = indexesThatAnswer(outpoints);
    const next = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(1_000);
    await next;
    expect(index.started).toEqual(outpoints);
  });

  it('that hangs again comes behind one that hung before', async () => {
    const outpoints = outpointsOf(8);
    const [first, second, ...others] = outpoints;
    indexesThatAnswer(outpoints, { replyOf: () => 'silent' });
    for (const hanging of [first, second, first]) {
      const check = checkAll([hanging]);
      await vi.advanceTimersByTimeAsync(checkMs);
      await check;
    }
    const index = indexesThatAnswer(outpoints);
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(1_000);
    await checks;
    expect(index.started).toEqual([...others, second, first]);
  });

  it('keeps its place when its caller gave the check up', async () => {
    const outpoints = outpointsOf(12);
    indexesThatAnswer(outpoints, { replyOf: () => 'silent' });
    const caller = new AbortController();
    const givenUp = Promise.allSettled(
      outpoints
        .slice(0, 5)
        .map(outpoint => classifyOutpointAt(outpoint, indexes, { signal: caller.signal }))
    );
    await vi.advanceTimersByTimeAsync(1_000);
    caller.abort();
    await givenUp;
    const index = indexesThatAnswer(outpoints);
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(1_000);
    await checks;
    expect(index.started).toEqual(outpoints);
  });

  it('is one of a thousand at most: of more, the first to hang is back in its place', async () => {
    const [neverAsked, ...coins] = outpointsOf(1_002);
    const { checkInTurn } = createCoinCheckLine({ atOnce: 1_001, checkMs, lastTryMs: 10_000 });
    const hung = Promise.allSettled(
      coins.map(coin => checkInTurn(coin, () => new Promise(() => undefined)))
    );
    await vi.advanceTimersByTimeAsync(checkMs);
    await hung;
    const started: string[] = [];
    await Promise.all(
      [...coins.toReversed(), neverAsked].map(coin =>
        checkInTurn(coin, () => {
          started.push(coin);
          return Promise.resolve();
        })
      )
    );
    // The first one counts as never asked, the others follow from the oldest on.
    const [forgotten, ...remembered] = coins;
    expect(started).toEqual([forgotten, neverAsked, ...remembered]);
  });

  it('keeps its place at other indexes, and once the order is forgotten', async () => {
    const outpoints = outpointsOf(12);
    const elsewhere = { ...indexes, ordApiUrl: 'https://ord.cat21.space' };
    expect(await orderAfterFiveHung(outpoints, { at: elsewhere })).toEqual(outpoints);
    const forgotten = await orderAfterFiveHung(outpoints, {
      before: () => Promise.resolve(forgetCoinOrder()),
    });
    expect(forgotten).toEqual(outpoints);
  });

  it('no index is asked about more than five coins at once, also right after checks ended', async () => {
    const open = new Map<string, number>();
    let most = 0;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      const { host } = new URL(url);
      open.set(host, (open.get(host) ?? 0) + 1);
      most = Math.max(most, ...open.values());
      // As the browser does: a request ends with its signal.
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          open.set(host, (open.get(host) ?? 0) - 1);
          reject(new Error('aborted'));
        });
      });
    });
    const checks = checkAll(outpointsOf(30));
    await vi.advanceTimersByTimeAsync(checkMs + 5_000);
    expect([...open.values()]).toEqual([atOnce, atOnce]);
    await vi.advanceTimersByTimeAsync(5_000);
    await checks;
    expect(most).toBe(atOnce);
    expect([...open.values()]).toEqual([0, 0]);
  });
});

describe('a list that is handed over five coins at a time', () => {
  /** The SDK's coin selection asks for the next coin as soon as one has ended. */
  async function select(outpoints: string[]) {
    const coins = outpoints.map(outpoint => ({
      txid: outpoint.slice(0, 64),
      vout: 0,
      value: 10_000,
    }));
    const { candidates } = await selectFunding(coins, 1_000, {
      classify: outpoint => classifyOutpointAt(outpoint, indexes),
    });
    return candidates.map(({ bucket }) => bucket);
  }

  it.each([35, 200])(
    'silent: %i coins are not checked after 70 seconds, and a new try checks them all',
    async count => {
      const outpoints = outpointsOf(count);
      let isSilent = true;
      const index = indexesThatAnswer(outpoints, {
        replyOf: () => (isSilent ? 'silent' : 'clean'),
      });
      const ended = vi.fn();
      const checks = select(outpoints);
      void checks.then(ended);
      await vi.advanceTimersByTimeAsync(silenceMs - 1);
      expect(ended).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await checks).toEqual(outpoints.map(() => 'failed'));
      expect(index.started).toEqual(outpoints.slice(0, 2 * atOnce));

      isSilent = false;
      const again = select(outpoints);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await again).toEqual(outpoints.map(() => 'clean'));
    }
  );

  it('five that hang in front: all others have their answers', async () => {
    const outpoints = outpointsOf(35);
    const silent = outpoints.slice(0, atOnce);
    indexesThatAnswer(outpoints, {
      replyOf: outpoint => (silent.includes(outpoint) ? 'silent' : 'clean'),
    });
    const checks = select(outpoints);
    await vi.advanceTimersByTimeAsync(silenceMs);
    expect(await checks).toEqual(
      outpoints.map(outpoint => (silent.includes(outpoint) ? 'failed' : 'clean'))
    );
  });
});
