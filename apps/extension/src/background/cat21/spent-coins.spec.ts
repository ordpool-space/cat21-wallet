import { describe, expect, it, vi } from 'vitest';

import { UNCONFIRMED_ASK_MS } from '@shared/cat21/spent-coin-refusals';
import type { SpendOutcome } from '@shared/cat21/spent-outpoints';

import type { CoinSpend } from './outspend-read';
import { OUTSPEND_RELEASE_MS, createSpentCoins } from './spent-coins';

const KEY = 'cat21:spent-coins';
const COIN = `${'a1'.repeat(32)}:0`;
const OTHER = `${'a2'.repeat(32)}:1`;
/** The mark of a caller that asks for no call: only what is noted counts. */
const NO_CALL = Number.POSITIVE_INFINITY;
const NOTE = { id: 'a', at: 1, outcome: 'sent' };

/** One browser session: its storage outlives the workers started on it. */
function browserSession() {
  const items = new Map<string, unknown>();
  const fails = { get: false, set: false };
  const clock = { ms: 1_000_000 };
  let attempts = 0;
  const readSpend = vi.fn((_outpoint: string) => Promise.resolve<CoinSpend>('unconfirmed'));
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
    const coins = createSpentCoins({ area, now: () => clock.ms, readSpend });
    return {
      ...coins,
      /** Notes a broadcast of `outpoints`, its own attempt each time, and answers its id. */
      async remember(outpoints: string[], outcome: SpendOutcome) {
        const id = `attempt-${(attempts += 1)}`;
        await coins.note({ id, outpoints }, outcome);
        return id;
      },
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
  return { items, fails, clock, readSpend, startWorker };
}

async function isSpent(worker: Pick<ReturnType<typeof createSpentCoins>, 'spentAmong'>) {
  return [...(await worker.spentAmong([COIN, OTHER], NO_CALL)).keys()];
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

  it('a call that runs since before the broadcast still finds the coin spent after its release', async () => {
    const { startWorker } = browserSession();
    const worker = startWorker();
    await worker.read('a', [COIN]);
    const running = worker.mark();
    await worker.remember([COIN], 'unclear');
    await worker.read('a', []);
    const later = worker.mark();
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(new Map());

    expect(await worker.spentAmong([COIN], running)).toEqual(new Map([[COIN, 'unclear']]));
    expect(await worker.holdForAgent({ id: 'x', outpoints: [COIN] }, running)).toBe('unclear');
    // One that starts now reads its coins anew.
    expect(await worker.spentAmong([COIN], later)).toEqual(new Map());
    expect(await worker.holdForAgent({ id: 'y', outpoints: [COIN] }, later)).toBeNull();
    // Another call that started then finds that hold in turn, though a read saw
    // the transaction before its answer was in.
    await worker.read('a', [], [COIN]);
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(new Map());
    expect(await worker.spentAmong([COIN], later)).toEqual(new Map([[COIN, 'unclear']]));
  });

  it('a page that names when it began to read finds only what was spent from then on', async () => {
    const { clock, startWorker } = browserSession();
    const worker = startWorker();
    await worker.read('a', [COIN, OTHER]);
    await worker.remember([OTHER], 'sent');
    clock.ms += 1;
    const opened = clock.ms;
    await worker.remember([COIN], 'sent');
    // Both transactions are seen, which takes the notes away.
    await worker.read('a', []);
    expect(await worker.spentAmong([COIN, OTHER], worker.markAt(opened))).toEqual(
      new Map([[COIN, 'sent']])
    );
    expect(await worker.spentAmong([COIN, OTHER], worker.markAt(opened + 1))).toEqual(new Map());
    expect(worker.markAt(0)).toBe(0);
  });

  it('a clear refusal takes only its own spend away, for a running call too', async () => {
    const { startWorker } = browserSession();
    const worker = startWorker();
    await worker.read('a', [COIN]);
    const running = worker.mark();
    const refused = await worker.remember([COIN], 'unclear');
    await worker.note({ id: refused, outpoints: [COIN] }, 'refused');
    expect(await worker.spentAmong([COIN], running)).toEqual(new Map());

    const second = await worker.remember([COIN], 'unclear');
    await worker.remember([COIN], 'sent');
    await worker.note({ id: second, outpoints: [COIN] }, 'refused');
    await worker.read('a', []);
    expect(await worker.spentAmong([COIN], running)).toEqual(new Map([[COIN, 'sent']]));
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
    const { clock, readSpend, startWorker } = browserSession();
    await startWorker().remember([COIN], 'unclear');
    const worker = startWorker();
    readSpend.mockResolvedValue('unspent');
    expect(OUTSPEND_RELEASE_MS).toBe(600_000);
    clock.ms += OUTSPEND_RELEASE_MS - 1;
    expect(await isSpent(worker)).toEqual([COIN]);
    expect(readSpend).not.toHaveBeenCalled();
    clock.ms += 1;
    // A read that cannot tell is asked again.
    readSpend.mockRejectedValueOnce(new Error('outspends: HTTP 503'));
    expect(await isSpent(worker)).toEqual([COIN]);
    expect(await isSpent(worker)).toEqual([]);
    expect(readSpend.mock.calls).toEqual([[COIN], [COIN]]);
    expect(await isSpent(startWorker())).toEqual([]);
  });

  it('an unclear outcome goes with a later read that no longer lists the coin, too', async () => {
    const { startWorker, readSpend } = browserSession();
    const worker = startWorker();
    await worker.read('a', [COIN]);
    await worker.remember([COIN], 'unclear');
    await worker.read('a', []);
    expect(await isSpent(worker)).toEqual([]);
    expect(readSpend).not.toHaveBeenCalled();
  });

  it('a sent coin no account read lists goes the same way: its transaction was dropped', async () => {
    const { clock, readSpend, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'sent');
    // Reads of the payment account never name a cat's coin.
    await worker.read('a', [OTHER]);
    readSpend.mockResolvedValue('unspent');
    clock.ms += OUTSPEND_RELEASE_MS - 1;
    expect(await isSpent(worker)).toEqual([COIN]);
    expect(readSpend).not.toHaveBeenCalled();
    clock.ms += 1;
    expect(await isSpent(worker)).toEqual([]);
    expect(readSpend.mock.calls).toEqual([[COIN]]);
  });

  it('the 10 minutes run from the last note, a fee bump of the same coin included', async () => {
    const { clock, readSpend, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'sent');
    clock.ms += OUTSPEND_RELEASE_MS - 1;
    await worker.remember([COIN], 'unclear');
    readSpend.mockResolvedValue('unspent');
    clock.ms += OUTSPEND_RELEASE_MS - 1;
    // One of the two clearly went out.
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(new Map([[COIN, 'sent']]));
    expect(readSpend).not.toHaveBeenCalled();
    clock.ms += 1;
    expect(await isSpent(worker)).toEqual([]);
  });

  it.each(['sent', 'unclear'] as const)(
    'a failed outspend read releases no %s coin',
    async outcome => {
      const { clock, readSpend, startWorker } = browserSession();
      const worker = startWorker();
      await worker.remember([COIN], outcome);
      clock.ms += OUTSPEND_RELEASE_MS;
      readSpend.mockRejectedValueOnce(new Error('outspends: HTTP 503'));
      expect(await isSpent(worker)).toEqual([COIN]);
    }
  );

  it('a coin a confirmed transaction spends counts as sent, and is not asked for again', async () => {
    const { clock, readSpend, startWorker } = browserSession();
    const worker = startWorker();
    const id = await worker.remember([COIN], 'unclear');
    clock.ms += OUTSPEND_RELEASE_MS;
    readSpend.mockResolvedValue('confirmed');
    const sent = new Map([[COIN, 'sent']]);
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(sent);
    clock.ms += UNCONFIRMED_ASK_MS;
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(sent);
    expect(await startWorker().spentAmong([COIN], NO_CALL)).toEqual(sent);
    expect(readSpend).toHaveBeenCalledTimes(1);
    expect(await worker.holdForAgent({ id: 'agent', outpoints: [COIN] }, NO_CALL)).toBe('sent');

    // Neither a late answer nor another try of the coin changes that.
    await worker.note({ id, outpoints: [COIN] }, 'refused');
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(sent);
    await worker.remember([COIN], 'unclear');
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(sent);
    // The account's own read still frees it.
    await worker.read('a', [], [COIN]);
    expect(await isSpent(worker)).toEqual([]);
  });

  it('an unconfirmed spend counts as sent, and is asked for again after an hour', async () => {
    const { clock, readSpend, startWorker } = browserSession();
    const worker = startWorker();
    const id = await worker.remember([COIN], 'unclear');
    clock.ms += OUTSPEND_RELEASE_MS;
    readSpend.mockResolvedValue('unconfirmed');
    const sent = new Map([[COIN, 'sent']]);
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(sent);
    // A late refusal of ours says nothing about that transaction.
    await worker.note({ id, outpoints: [COIN] }, 'refused');
    expect(UNCONFIRMED_ASK_MS).toBe(3_600_000);
    clock.ms += UNCONFIRMED_ASK_MS - 1;
    expect(await startWorker().spentAmong([COIN], NO_CALL)).toEqual(sent);
    expect(readSpend).toHaveBeenCalledTimes(1);
    // The hour starts anew with every answer, and a failed read frees nothing.
    clock.ms += 1;
    readSpend.mockRejectedValueOnce(new Error('outspends: HTTP 503'));
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(sent);
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(sent);
    expect(readSpend).toHaveBeenCalledTimes(3);
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(sent);
    expect(readSpend).toHaveBeenCalledTimes(3);
  });

  it('a coin noted again waits its 10 minutes, though the last answer is old', async () => {
    const { clock, readSpend, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'sent');
    clock.ms += OUTSPEND_RELEASE_MS;
    readSpend.mockResolvedValueOnce('unconfirmed').mockResolvedValue('unspent');
    expect(await isSpent(worker)).toEqual([COIN]);
    clock.ms += UNCONFIRMED_ASK_MS;
    await worker.remember([COIN], 'sent');
    clock.ms += OUTSPEND_RELEASE_MS - 1;
    expect(await isSpent(worker)).toEqual([COIN]);
    clock.ms += 1;
    expect(await isSpent(worker)).toEqual([]);
  });

  it('a spend that never confirms frees the coin again: a cat no account read lists', async () => {
    const { clock, readSpend, startWorker } = browserSession();
    await startWorker().remember([COIN], 'sent');
    clock.ms += OUTSPEND_RELEASE_MS;
    readSpend.mockResolvedValue('unconfirmed');
    expect(await isSpent(startWorker())).toEqual([COIN]);
    readSpend.mockResolvedValue('unspent');
    clock.ms += UNCONFIRMED_ASK_MS;
    expect(await isSpent(startWorker())).toEqual([]);
  });

  it('a clear "spent" holds for a coin noted again while it was read', async () => {
    const { clock, readSpend, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'unclear');
    clock.ms += OUTSPEND_RELEASE_MS;
    readSpend.mockImplementationOnce(async () => {
      await worker.remember([COIN], 'unclear');
      return 'confirmed';
    });
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(new Map([[COIN, 'sent']]));
  });

  it('of two holds of one coin at the same time only the first gets it', async () => {
    const worker = browserSession().startWorker();
    const holds = ['one', 'two'].map(id => worker.holdForAgent({ id, outpoints: [COIN] }, NO_CALL));
    expect(await Promise.all(holds)).toEqual([null, 'unclear']);
  });

  it('a refusal takes its own note away, on every coin, and no other', async () => {
    const { startWorker, items } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'sent');
    const second = { id: 'second', outpoints: [COIN, OTHER] };
    await worker.note(second, 'unclear');
    expect(await isSpent(worker)).toEqual([COIN, OTHER]);
    // The answer reaches another worker than the note.
    const restarted = startWorker();
    await restarted.note(second, 'refused');
    expect(await isSpent(restarted)).toEqual([COIN]);
    await restarted.note({ id: 'attempt-1', outpoints: [COIN] }, 'refused');
    expect(items.get(KEY)).toEqual({});
  });

  it('the answer of an attempt replaces its note', async () => {
    const { startWorker, items } = browserSession();
    const worker = startWorker();
    const attempt = { id: 'one', outpoints: [COIN] };
    expect(await worker.holdForAgent(attempt, NO_CALL)).toBeNull();
    expect(await worker.spentAmong([COIN], NO_CALL)).toEqual(new Map([[COIN, 'unclear']]));
    await worker.note(attempt, 'sent');
    expect(items.get(KEY)).toEqual({
      [COIN]: {
        notes: [{ id: 'one', at: 1_000_000, outcome: 'sent' }],
        readBy: null,
        spend: null,
      },
    });
  });

  it.each(['sent', 'unclear'] as const)(
    'the agent takes no coin another broadcast noted as %s, and notes nothing then',
    async outcome => {
      const { startWorker } = browserSession();
      const worker = startWorker();
      await worker.remember([COIN], outcome);
      expect(await worker.holdForAgent({ id: 'agent', outpoints: [OTHER, COIN] }, NO_CALL)).toBe(
        outcome
      );
      expect(await isSpent(worker)).toEqual([COIN]);
    }
  );

  it('a note of the agent the storage does not take rejects and is not tried again', async () => {
    const { fails, startWorker } = browserSession();
    const worker = startWorker();
    fails.set = true;
    await expect(worker.holdForAgent({ id: 'agent', outpoints: [COIN] }, NO_CALL)).rejects.toThrow(
      'spent-coins-unreadable'
    );
    fails.set = false;
    expect(await isSpent(worker)).toEqual([]);
  });

  it('an answer that is not stored: the note from before the broadcast outlives a restart', async () => {
    const { fails, startWorker } = browserSession();
    const attempt = { id: 'agent', outpoints: [COIN] };
    const worker = startWorker();
    await worker.holdForAgent(attempt, NO_CALL);
    fails.set = true;
    expect(await worker.note(attempt, 'sent')).toBe(false);
    // The worker stops before the storage takes writes again.
    expect(await isSpent(startWorker())).toEqual([COIN]);
  });

  it('a coin spent again while the outspend read runs stays', async () => {
    const { clock, readSpend, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'unclear');
    clock.ms += OUTSPEND_RELEASE_MS;
    readSpend.mockImplementationOnce(async () => {
      clock.ms += 1;
      await worker.remember([COIN], 'sent');
      return 'unspent';
    });
    expect(await isSpent(worker)).toEqual([COIN]);
  });

  it('storage that cannot be read refuses, and is never read as empty', async () => {
    const { fails, startWorker } = browserSession();
    const worker = startWorker();
    await worker.remember([COIN], 'sent');
    fails.get = true;
    await expect(worker.spentAmong([], NO_CALL)).rejects.toThrow('spent-coins-unreadable');
    await expect(worker.read('a', [])).rejects.toThrow('spent-coins-unreadable');
    fails.get = false;
    expect(await isSpent(worker)).toEqual([COIN]);
  });

  it.each([
    ['no map', []],
    ['a key that is no outpoint', { x: { notes: [NOTE], readBy: null, spend: null } }],
    ['no notes', { [COIN]: { readBy: null, spend: null } }],
    ['an empty list of notes', { [COIN]: { notes: [], readBy: null, spend: null } }],
    ['no id', { [COIN]: { notes: [{ at: 1, outcome: 'sent' }], readBy: null, spend: null } }],
    ['no time', { [COIN]: { notes: [{ id: 'a', outcome: 'sent' }], readBy: null, spend: null } }],
    [
      'an unknown outcome',
      { [COIN]: { notes: [{ ...NOTE, outcome: 'gone' }], readBy: null, spend: null } },
    ],
    [
      'a spend without a time',
      { [COIN]: { notes: [NOTE], readBy: null, spend: { isConfirmed: true } } },
    ],
    ['a spend without its state', { [COIN]: { notes: [NOTE], readBy: null, spend: { at: 1 } } }],
    ['a reader of another type', { [COIN]: { notes: [NOTE], readBy: 7, spend: null } }],
    ['no word on whether it is spent', { [COIN]: { notes: [NOTE], readBy: null } }],
  ])('stored coins of another shape refuse: %s', async (_label, stored) => {
    const { items, startWorker } = browserSession();
    items.set(KEY, stored);
    await expect(startWorker().spentAmong([], NO_CALL)).rejects.toThrow('spent-coins-unreadable');
  });

  it('a broadcast whose coins cannot be stored blocks the agent until they are', async () => {
    const { fails, startWorker } = browserSession();
    const worker = startWorker();
    fails.set = true;
    expect(await worker.note({ id: 'popup', outpoints: [COIN] }, 'sent')).toBe(false);
    await expect(worker.spentAmong([], NO_CALL)).rejects.toThrow('spent-coins-unreadable');
    fails.set = false;
    expect(await isSpent(worker)).toEqual([COIN]);
    expect(await isSpent(startWorker())).toEqual([COIN]);
  });
});
