import { describe, expect, it, vi } from 'vitest';

import { SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';

import { createOneAtATime } from './one-at-a-time';
import {
  SpendLedgerError,
  accountsWithSpend,
  createSpendLedger as createLedger,
  utcDayKey,
} from './spend-ledger';

const ACCOUNT = 'e87a850b:0';
const OTHER = 'e87a850b:1';
const MAX_MONEY_SATS = 2_100_000_000_000_000;

/** A ledger with an order of its own. */
function createSpendLedger(deps: Omit<Parameters<typeof createLedger>[0], 'oneAtATime'>) {
  return createLedger({ ...deps, oneAtATime: createOneAtATime() });
}

/**
 * An in-memory chrome.storage.local. `sortKeys` returns objects with their keys
 * sorted, as Chrome's own storage may: the ledger must not depend on key order.
 */
function memoryArea(initial: Record<string, unknown> = {}, opts: { sortKeys?: boolean } = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
  function sorted(value: unknown): unknown {
    if (!opts.sortKeys || typeof value !== 'object' || value === null || Array.isArray(value)) {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, sorted(v)])
    );
  }
  return {
    store,
    get: vi.fn((key: string) =>
      Promise.resolve(store.has(key) ? { [key]: sorted(structuredClone(store.get(key))) } : {})
    ),
    set: vi.fn((items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
      return Promise.resolve();
    }),
  };
}

function clockAt(iso: string) {
  let now = new Date(iso);
  return {
    now: () => now,
    set(next: string) {
      now = new Date(next);
    },
  };
}

function legacyRoot(spentToday: Record<string, { sats: number; dayKey: string }>) {
  return { 'persist:root': { agentPolicy: { policies: {}, spentToday } } };
}

/** A ledger that already carried over, so a test's first write is its own booking. */
function carried(accounts: Record<string, { dayKey: string; sats: number }> = {}) {
  return { [SPEND_LEDGER_KEY]: { carriedOver: true, accounts } };
}

const AT_NOON = '2026-12-12T12:00:00Z';

it('the accounts with a booking of any day, for one who only reads', async () => {
  const local = memoryArea(
    carried({
      [ACCOUNT]: { dayKey: '2026-12-01', sats: 1 },
      [OTHER]: { dayKey: '2026-12-12', sats: 2 },
    })
  );
  expect(await accountsWithSpend(local)).toEqual([ACCOUNT, OTHER]);
  expect(await accountsWithSpend(memoryArea())).toEqual([]);
  expect(local.set).not.toHaveBeenCalled();
});

describe('utcDayKey', () => {
  it('names the UTC day, not the local one', () => {
    expect(utcDayKey(new Date('2026-12-12T23:30:00-05:00'))).toBe('2026-12-13');
  });
});

describe('spend ledger: booking', () => {
  it('books upwards and reports the total of the UTC day', async () => {
    const ledger = createSpendLedger({ local: memoryArea(), now: clockAt(AT_NOON).now });
    expect(await ledger.spentToday(ACCOUNT)).toBe(0);
    expect(await ledger.book(ACCOUNT, 1_000)).toBe(1_000);
    expect(await ledger.book(ACCOUNT, 500)).toBe(1_500);
    expect(await ledger.spentToday(ACCOUNT)).toBe(1_500);
    expect(await ledger.spentToday(OTHER)).toBe(0);
  });

  it('keeps its totals across a service-worker restart (a new instance on the same storage)', async () => {
    const local = memoryArea();
    await createSpendLedger({ local, now: clockAt(AT_NOON).now }).book(ACCOUNT, 2_500);
    const restarted = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    expect(await restarted.spentToday(ACCOUNT)).toBe(2_500);
  });

  it.each([
    0,
    -1,
    -0,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    1.5,
    '100',
    2 ** 53,
    MAX_MONEY_SATS + 1,
  ])('refuses to book %s: whole sats above zero, no more than all bitcoin', async amount => {
    const ledger = createSpendLedger({ local: memoryArea(), now: clockAt(AT_NOON).now });
    await expect(ledger.book(ACCOUNT, amount)).rejects.toEqual(
      new SpendLedgerError('invalid-amount')
    );
    await expect(
      ledger.bookIfAllowed(ACCOUNT, amount, () => Promise.resolve(true))
    ).rejects.toEqual(new SpendLedgerError('invalid-amount'));
    expect(await ledger.spentToday(ACCOUNT)).toBe(0);
  });

  it('refuses a booking that would push the total past all bitcoin', async () => {
    const ledger = createSpendLedger({
      local: memoryArea(carried({ [ACCOUNT]: { dayKey: '2026-12-12', sats: MAX_MONEY_SATS } })),
      now: clockAt(AT_NOON).now,
    });
    await expect(ledger.book(ACCOUNT, 1)).rejects.toEqual(new SpendLedgerError('invalid-amount'));
    expect(await ledger.spentToday(ACCOUNT)).toBe(MAX_MONEY_SATS);
  });

  it.each(['__proto__', 'constructor', 'fp:0', '', 'E87A850B:0', 'e87a850b:00'])(
    'refuses the account id %j',
    async accountId => {
      const ledger = createSpendLedger({ local: memoryArea(), now: clockAt(AT_NOON).now });
      await expect(ledger.book(accountId, 100)).rejects.toEqual(
        new SpendLedgerError('invalid-account')
      );
      await expect(
        ledger.bookIfAllowed(accountId, 100, () => Promise.resolve(true))
      ).rejects.toEqual(new SpendLedgerError('invalid-account'));
      await expect(ledger.spentToday(accountId)).rejects.toEqual(
        new SpendLedgerError('invalid-account')
      );
    }
  );

  it('offers no way to lower, reset or set a total', () => {
    const ledger = createSpendLedger({ local: memoryArea(), now: clockAt(AT_NOON).now });
    expect(Object.keys(ledger).sort()).toEqual([
      'book',
      'bookIfAllowed',
      'spentBeside',
      'spentToday',
    ]);
  });

  it('finds a booking by its id, and says what the others are', async () => {
    const ledger = createSpendLedger({ local: memoryArea(), now: clockAt(AT_NOON).now });
    await ledger.book(ACCOUNT, 500);
    await ledger.bookIfAllowed(ACCOUNT, 1_000, () => Promise.resolve(true), 'mine');
    await ledger.bookIfAllowed(
      ACCOUNT,
      1_000,
      () => Promise.resolve(true),
      'another of the same amount'
    );
    expect(await ledger.spentBeside(ACCOUNT, 'mine')).toEqual({ others: 1_500, own: 1_000 });
    expect(await ledger.spentToday(ACCOUNT)).toBe(2_500);
  });

  it.each([
    ['an id nobody booked under', ACCOUNT, 'unknown'],
    ['a booking of another account', OTHER, 'mine'],
  ])('counts everything for %s', async (_label, accountId, bookingId) => {
    const ledger = createSpendLedger({ local: memoryArea(), now: clockAt(AT_NOON).now });
    await ledger.bookIfAllowed(ACCOUNT, 1_000, () => Promise.resolve(true), 'mine');
    await ledger.book(OTHER, 1_000);
    expect(await ledger.spentBeside(accountId, bookingId)).toEqual({ others: 1_000, own: null });
  });

  it('counts everything for a booking of another day, also when the clock goes back', async () => {
    const clock = clockAt('2026-12-12T23:59:00Z');
    const ledger = createSpendLedger({ local: memoryArea(), now: clock.now });
    await ledger.bookIfAllowed(ACCOUNT, 1_000, () => Promise.resolve(true), 'mine');
    clock.set('2026-12-13T00:01:00Z');
    expect(await ledger.spentBeside(ACCOUNT, 'mine')).toEqual({ others: 0, own: 1_000 });
    await ledger.book(ACCOUNT, 3_000);
    expect(await ledger.spentBeside(ACCOUNT, 'mine')).toEqual({ others: 3_000, own: 1_000 });
    clock.set('2026-12-12T23:59:00Z');
    expect(await ledger.spentBeside(ACCOUNT, 'mine')).toEqual({ others: 3_000, own: 1_000 });
  });

  it('knows no booking that was not stored', async () => {
    const local = memoryArea(carried());
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    local.set.mockRejectedValueOnce(new Error('QUOTA_BYTES'));
    await expect(
      ledger.bookIfAllowed(ACCOUNT, 1_000, () => Promise.resolve(true), 'mine')
    ).rejects.toEqual(new SpendLedgerError('persist-failed'));
    expect(await ledger.spentBeside(ACCOUNT, 'mine')).toEqual({ others: 0, own: null });
  });

  it('starts a new day at zero when the UTC day moves forward', async () => {
    const clock = clockAt('2026-12-12T23:59:00Z');
    const ledger = createSpendLedger({ local: memoryArea(), now: clock.now });
    await ledger.book(ACCOUNT, 4_000);
    clock.set('2026-12-13T00:01:00Z');
    expect(await ledger.spentToday(ACCOUNT)).toBe(0);
    expect(await ledger.book(ACCOUNT, 100)).toBe(100);
  });

  it('keeps the stored day and its total when the clock is set back, for book and bookIfAllowed', async () => {
    const clock = clockAt('2026-12-13T10:00:00Z');
    const ledger = createSpendLedger({ local: memoryArea(), now: clock.now });
    await ledger.book(ACCOUNT, 4_000);
    clock.set('2026-12-12T10:00:00Z');
    expect(await ledger.spentToday(ACCOUNT)).toBe(4_000);
    expect(await ledger.book(ACCOUNT, 100)).toBe(4_100);
    const seen: number[] = [];
    await ledger.bookIfAllowed(ACCOUNT, 50, spent => {
      seen.push(spent);
      return Promise.resolve(true);
    });
    expect(seen).toEqual([4_100]);
  });

  it('reads back by value, so a storage that returns keys sorted still books', async () => {
    const local = memoryArea(carried(), { sortKeys: true });
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    expect(await ledger.book(OTHER, 300)).toBe(300);
    expect(await ledger.book(ACCOUNT, 200)).toBe(200);
  });
});

describe('spend ledger: one booking at a time, checked before it counts', () => {
  it('of two concurrent bookings just under the remaining limit, exactly one passes', async () => {
    const ledger = createSpendLedger({ local: memoryArea(), now: clockAt(AT_NOON).now });
    function allow(spent: number, sats: number) {
      return Promise.resolve(spent + sats <= 10_000);
    }
    const results = await Promise.allSettled([
      ledger.bookIfAllowed(ACCOUNT, 6_000, allow),
      ledger.bookIfAllowed(ACCOUNT, 6_000, allow),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toEqual([
      { status: 'rejected', reason: new SpendLedgerError('over-limit') },
    ]);
    expect(await ledger.spentToday(ACCOUNT)).toBe(6_000);
  });

  it("hands the check today's total and the amount, and does not count a booking it refuses", async () => {
    const ledger = createSpendLedger({
      local: memoryArea(carried({ [ACCOUNT]: { dayKey: '2026-12-12', sats: 700 } })),
      now: clockAt(AT_NOON).now,
    });
    const allow = vi.fn(() => Promise.resolve(false));
    await expect(ledger.bookIfAllowed(ACCOUNT, 500, allow)).rejects.toEqual(
      new SpendLedgerError('over-limit')
    );
    expect(allow).toHaveBeenCalledWith(700, 500);
    expect(await ledger.spentToday(ACCOUNT)).toBe(700);
  });

  it('keeps taking bookings after one failed', async () => {
    const local = memoryArea(carried());
    local.set.mockRejectedValueOnce(new Error('QUOTA_BYTES quota exceeded'));
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    await expect(ledger.book(ACCOUNT, 100)).rejects.toEqual(new SpendLedgerError('persist-failed'));
    expect(await ledger.book(ACCOUNT, 100)).toBe(100);
  });
});

describe('spend ledger: fails closed on storage', () => {
  it('refuses when writing the booking throws, and keeps the cause', async () => {
    const local = memoryArea(carried());
    const quota = new Error('QUOTA_BYTES quota exceeded');
    local.set.mockRejectedValueOnce(quota);
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    const refusal: unknown = await ledger.book(ACCOUNT, 100).catch(e => e);
    expect(refusal).toEqual(new SpendLedgerError('persist-failed'));
    expect(refusal instanceof Error ? refusal.cause : null).toBe(quota);
  });

  it('refuses when reading back does not show the booked total', async () => {
    const local = memoryArea(carried());
    // The write is lost: set resolves, the store keeps its old value.
    local.set.mockImplementationOnce(() => Promise.resolve());
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    await expect(ledger.book(ACCOUNT, 100)).rejects.toEqual(new SpendLedgerError('persist-failed'));
  });

  it('refuses when reading throws', async () => {
    const local = memoryArea();
    local.get.mockRejectedValueOnce(new Error('storage unavailable'));
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    await expect(ledger.spentToday(ACCOUNT)).rejects.toEqual(new SpendLedgerError('read-failed'));
  });

  it.each([
    [
      'a string total',
      { carriedOver: true, accounts: { [ACCOUNT]: { dayKey: '2026-12-12', sats: '9000' } } },
    ],
    [
      'a null total',
      { carriedOver: true, accounts: { [ACCOUNT]: { dayKey: '2026-12-12', sats: null } } },
    ],
    [
      'a bad account id',
      { carriedOver: true, accounts: { 'fp:0': { dayKey: '2026-12-12', sats: 5 } } },
    ],
    ['no carry-over flag', { accounts: {} }],
    ['not an object', 'corrupt'],
  ])('refuses a stored ledger with %s, instead of reading it as empty', async (_label, stored) => {
    const local = memoryArea({ [SPEND_LEDGER_KEY]: stored });
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    const damaged = new SpendLedgerError('record-damaged');
    await expect(ledger.spentToday(ACCOUNT)).rejects.toEqual(damaged);
    await expect(ledger.book(ACCOUNT, 1)).rejects.toEqual(damaged);
    expect(local.store.get(SPEND_LEDGER_KEY)).toEqual(stored);
  });

  it('is not touched when the popup writes persist:root back', async () => {
    const local = memoryArea();
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    await ledger.book(ACCOUNT, 2_000);
    // The popup persists its whole root, with an older spentToday.
    await local.set(legacyRoot({ [ACCOUNT]: { sats: 0, dayKey: '2026-12-12' } }));
    expect(await ledger.spentToday(ACCOUNT)).toBe(2_000);
  });
});

describe('spend ledger: carry-over from agentPolicy.spentToday while the ledger is absent', () => {
  it("takes today's old values, not yesterday's, and only once", async () => {
    const local = memoryArea(
      legacyRoot({
        [ACCOUNT]: { sats: 3_000, dayKey: '2026-12-12' },
        [OTHER]: { sats: 900, dayKey: '2026-12-11' },
      })
    );
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    expect(await ledger.spentToday(ACCOUNT)).toBe(3_000);
    expect(await ledger.spentToday(OTHER)).toBe(0);
    // a later popup write of a higher old value is not carried over again
    await local.set(legacyRoot({ [ACCOUNT]: { sats: 9_000, dayKey: '2026-12-12' } }));
    expect(await ledger.spentToday(ACCOUNT)).toBe(3_000);
    expect(local.store.get(SPEND_LEDGER_KEY)).toMatchObject({ carriedOver: true });
  });

  it('keeps an old value of a later day the clock already passed, with that day', async () => {
    const clock = clockAt(AT_NOON);
    const local = memoryArea(legacyRoot({ [ACCOUNT]: { sats: 1_200, dayKey: '2026-12-13' } }));
    const ledger = createSpendLedger({ local, now: clock.now });
    expect(await ledger.spentToday(ACCOUNT)).toBe(1_200);
    clock.set('2026-12-13T12:00:00Z');
    expect(await ledger.spentToday(ACCOUNT)).toBe(1_200);
  });

  it.each([
    ['the whole state', 'corrupt'],
    ['the agent policy', { agentPolicy: 'corrupt' }],
    ['the amounts', { agentPolicy: { spentToday: ['corrupt'] } }],
    [
      'the amount of an account',
      { agentPolicy: { spentToday: { [ACCOUNT]: { sats: '3000', dayKey: '2026-12-12' } } } },
    ],
  ])('refuses instead of reading nothing spent from %s', async (_label, root) => {
    const local = memoryArea({ 'persist:root': root });
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    await expect(ledger.spentToday(ACCOUNT)).rejects.toEqual(new SpendLedgerError('read-failed'));
    await expect(ledger.book(ACCOUNT, 1)).rejects.toEqual(new SpendLedgerError('read-failed'));
    expect(local.set).not.toHaveBeenCalled();
  });

  it.each([
    ['no stored state', undefined],
    ['no agent policy', {}],
    ['no amounts', { agentPolicy: { policies: {} } }],
    ['an entry no account has', { agentPolicy: { spentToday: { ':0': 'corrupt' } } }],
  ])('reads nothing spent from %s', async (_label, root) => {
    const local = memoryArea(root === undefined ? {} : { 'persist:root': root });
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    expect(await ledger.spentToday(ACCOUNT)).toBe(0);
  });

  it('refuses when the carry-over cannot be written', async () => {
    const local = memoryArea(legacyRoot({ [ACCOUNT]: { sats: 3_000, dayKey: '2026-12-12' } }));
    local.set.mockRejectedValueOnce(new Error('QUOTA_BYTES quota exceeded'));
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    await expect(ledger.spentToday(ACCOUNT)).rejects.toEqual(
      new SpendLedgerError('persist-failed')
    );
  });
});
