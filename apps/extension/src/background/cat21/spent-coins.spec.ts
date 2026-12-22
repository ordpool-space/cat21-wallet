import { describe, expect, it, vi } from 'vitest';

import { UNCLEAR_RELEASE_MS, createSpentCoins } from './spent-coins';

const KEY = 'cat21:spent-coins';
const COIN = `${'a1'.repeat(32)}:0`;
const OTHER = `${'a2'.repeat(32)}:1`;

/** One browser session: its storage outlives the workers started on it. */
function browserSession() {
  const items = new Map<string, unknown>();
  const fails = { get: false, set: false };
  const clock = { ms: 1_000_000 };
  const isUnspent = vi.fn((_outpoint: string) => Promise.resolve(false));
  const area = {
    get: (key: string) =>
      fails.get
        ? Promise.reject(new Error('storage is gone'))
        : Promise.resolve(items.has(key) ? { [key]: structuredClone(items.get(key)) } : {}),
    set: (entries: Record<string, unknown>) => {
      if (fails.set) return Promise.reject(new Error('QUOTA_BYTES'));
      for (const [key, value] of Object.entries(entries)) items.set(key, structuredClone(value));
      return Promise.resolve();
    },
  };
  function startWorker() {
    const coins = createSpentCoins({ area, now: () => clock.ms, isUnspent });
    return {
      ...coins,
      /** A read of `account` that lists `unspent`, and `pending` as spent by a pending transaction. */
      read(account: string, unspent: string[], pending: string[] = []) {
        return coins.duringRead(
          account,
          () => Promise.resolve('read'),
          () => ({ unspent: new Set(unspent), known: new Set([...unspent, ...pending]) })
        );
      },
    };
  }
  return { items, fails, clock, isUnspent, startWorker };
}

async function isSpent(worker: Pick<ReturnType<typeof createSpentCoins>, 'spentAmong'>) {
  return [...(await worker.spentAmong([COIN, OTHER]))];
}

describe('the coins a broadcast spent, kept for the agent', () => {
  it('a lagging read after a worker restart lists the coin: it stays blocked', async () => {
    const { startWorker } = browserSession();
    await startWorker().remember([COIN], 'sent');
    const restarted = startWorker();
    await restarted.read('a', [COIN, OTHER]);
    expect(await isSpent(restarted)).toEqual([COIN]);
    // The next read has caught up.
    await restarted.read('a', [OTHER]);
    expect(await isSpent(restarted)).toEqual([]);
    expect(await isSpent(startWorker())).toEqual([]);
  });

  it('a read that was running at the broadcast releases nothing', async () => {
    const { startWorker } = browserSession();
    const worker = startWorker();
    await worker.read('a', [COIN]);
    const waiting: ((value: string) => void)[] = [];
    const running = worker.duringRead(
      'a',
      () => new Promise<string>(resolve => void waiting.push(resolve)),
      () => ({ unspent: new Set<string>(), known: new Set<string>() })
    );
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    await worker.remember([COIN], 'sent');
    waiting.forEach(answer => answer('read'));
    await running;
    expect(await isSpent(worker)).toEqual([COIN]);
    await worker.read('a', []);
    expect(await isSpent(worker)).toEqual([]);
  });

  it('a read of another account releases nothing', async () => {
    const { startWorker } = browserSession();
    const worker = startWorker();
    await worker.read('a', [COIN]);
    await worker.remember([COIN], 'sent');
    await worker.read('b', [OTHER]);
    expect(await isSpent(worker)).toEqual([COIN]);
    await worker.read('a', []);
    expect(await isSpent(worker)).toEqual([]);
  });

  it('a coin no read has listed stays; one a read names under a pending transaction goes', async () => {
    const { startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'sent');
    await worker.read('a', [OTHER]);
    expect(await isSpent(worker)).toEqual([COIN]);
    await worker.read('a', [OTHER], [COIN]);
    expect(await isSpent(worker)).toEqual([]);
  });

  it('an unclear outcome: released after 10 minutes when a fresh outspend read says unspent', async () => {
    const { clock, isUnspent, startWorker } = browserSession();
    await startWorker().remember([COIN], 'unclear');
    const worker = startWorker();
    isUnspent.mockResolvedValue(true);
    expect(UNCLEAR_RELEASE_MS).toBe(600_000);
    clock.ms += UNCLEAR_RELEASE_MS - 1;
    expect(await isSpent(worker)).toEqual([COIN]);
    expect(isUnspent).not.toHaveBeenCalled();
    clock.ms += 1;
    isUnspent.mockResolvedValueOnce(false);
    expect(await isSpent(worker)).toEqual([COIN]);
    expect(await isSpent(worker)).toEqual([]);
    expect(isUnspent.mock.calls).toEqual([[COIN], [COIN]]);
    expect(await isSpent(startWorker())).toEqual([]);
  });

  it('an unclear outcome goes with a later read that no longer lists the coin, too', async () => {
    const { startWorker, isUnspent } = browserSession();
    const worker = startWorker();
    await worker.read('a', [COIN]);
    await worker.remember([COIN], 'unclear');
    await worker.read('a', []);
    expect(await isSpent(worker)).toEqual([]);
    expect(isUnspent).not.toHaveBeenCalled();
  });

  it('a coin that clearly went out is not released by the outspend read', async () => {
    const { clock, isUnspent, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'sent');
    // A fee bump of it with an unclear outcome: one of the two is out.
    await worker.remember([COIN], 'unclear');
    isUnspent.mockResolvedValue(true);
    clock.ms += 10 * UNCLEAR_RELEASE_MS;
    expect(await isSpent(worker)).toEqual([COIN]);
    expect(isUnspent).not.toHaveBeenCalled();
  });

  it('a failed outspend read releases nothing', async () => {
    const { clock, isUnspent, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'unclear');
    clock.ms += UNCLEAR_RELEASE_MS;
    isUnspent.mockRejectedValueOnce(new Error('outspends: HTTP 503'));
    expect(await isSpent(worker)).toEqual([COIN]);
  });

  it('a coin spent again while the outspend read runs stays', async () => {
    const { clock, isUnspent, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'unclear');
    clock.ms += UNCLEAR_RELEASE_MS;
    isUnspent.mockImplementationOnce(async () => {
      clock.ms += 1;
      await worker.remember([COIN], 'sent');
      return true;
    });
    expect(await isSpent(worker)).toEqual([COIN]);
  });

  it('storage that cannot be read refuses, and is never read as empty', async () => {
    const { fails, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'sent');
    fails.get = true;
    await expect(worker.spentAmong([])).rejects.toThrow('spent-coins-unreadable');
    await expect(worker.read('a', [])).rejects.toThrow('spent-coins-unreadable');
    fails.get = false;
    expect(await isSpent(worker)).toEqual([COIN]);
  });

  it.each([
    ['no map', []],
    ['a key that is no outpoint', { x: { at: 1, outcome: 'sent', readBy: null } }],
    ['no time', { [COIN]: { outcome: 'sent', readBy: null } }],
    ['an unknown outcome', { [COIN]: { at: 1, outcome: 'gone', readBy: null } }],
    ['a reader of another type', { [COIN]: { at: 1, outcome: 'sent', readBy: 7 } }],
  ])('stored coins of another shape refuse: %s', async (_label, stored) => {
    const { items, startWorker } = browserSession();
    items.set(KEY, stored);
    await expect(startWorker().spentAmong([])).rejects.toThrow('spent-coins-unreadable');
  });

  it('a broadcast whose coins cannot be stored blocks the agent until they are', async () => {
    const { fails, startWorker } = browserSession();
    const worker = startWorker();
    fails.set = true;
    await expect(worker.remember([COIN], 'sent')).resolves.toBeUndefined();
    await expect(worker.spentAmong([])).rejects.toThrow('spent-coins-unreadable');
    fails.set = false;
    expect(await isSpent(worker)).toEqual([COIN]);
    expect(await isSpent(startWorker())).toEqual([COIN]);
  });
});
