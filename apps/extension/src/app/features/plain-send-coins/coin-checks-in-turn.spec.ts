import { type OutputAnswers, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { classifyOutpointAt } from './classify-coin';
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

type Reply = 'clean' | 'busy' | 'silent';

/**
 * Both indexes behind one `fetch`: every coin is clean unless `replyOf` says
 * otherwise, each answer takes `answerMs`. `silent` never answers and never
 * hears an abort either.
 */
function indexesThatAnswer(
  outpoints: string[],
  { answerMs = 10, replyOf = () => 'clean' }: IndexBehaviour = {}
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
    if (reply === 'silent') return new Promise<Response>(() => undefined);
    await new Promise(resolve => setTimeout(resolve, answerMs));
    const left = (open.get(outpoint) ?? 1) - 1;
    if (left === 0) open.delete(outpoint);
    else open.set(outpoint, left);
    return reply === 'busy' ? new Response('busy', { status: 503 }) : answer(url);
  });
  return { started, mostOpen: () => mostOpen };
}
interface IndexBehaviour {
  answerMs?: number;
  replyOf?(outpoint: string): Reply;
}

function checkAll(outpoints: string[]) {
  return Promise.allSettled(outpoints.map(outpoint => classifyOutpointAt(outpoint, indexes)));
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  // Ends what a test left without an answer, so no test starts with a line.
  await vi.advanceTimersByTimeAsync(10 * checkMs);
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
    const silent = outpoints.slice(0, atOnce);
    const index = indexesThatAnswer(outpoints, {
      replyOf: outpoint => (silent.includes(outpoint) ? 'silent' : 'clean'),
    });
    const checks = checkAll(outpoints);
    await vi.advanceTimersByTimeAsync(checkMs - 100);
    expect(index.started).toEqual(silent);
    await vi.advanceTimersByTimeAsync(1_000);
    const answers = await checks;
    expect(answers.slice(0, atOnce)).toEqual(
      silent.map(() => ({
        status: 'rejected',
        reason: new Error('The content index did not answer in time.'),
      }))
    );
    expect(answers.slice(atOnce).every(answer => answer.status === 'fulfilled')).toBe(true);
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
