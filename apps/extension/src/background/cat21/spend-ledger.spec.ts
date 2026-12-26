import { describe, expect, it, vi } from 'vitest';

import { SPEND_LEDGER_DAMAGED_KEY, SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';

import { createOneAtATime } from './one-at-a-time';
import {
  RecordDamagedError,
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

describe('spend ledger: a damaged one', () => {
  const DAY = 86_400_000;
  const FOUND = '2026-12-12';
  /** The first moment of the day after the next. */
  const OPENS = Date.parse('2026-12-14T00:00:00.000Z');

  function damagedArea(stored: unknown = 'corrupt', mark?: unknown) {
    return memoryArea({
      [SPEND_LEDGER_KEY]: stored,
      ...(mark === undefined ? {} : { [SPEND_LEDGER_DAMAGED_KEY]: mark }),
    });
  }
  /** What the ledger is refused with, for a read and for a booking. */
  async function refusals(ledger: ReturnType<typeof createSpendLedger>) {
    const asked: unknown[] = [
      await ledger.spentToday(ACCOUNT).catch((e: unknown) => e),
      await ledger.book(ACCOUNT, 1).catch((e: unknown) => e),
    ];
    return asked.map(e => (e instanceof RecordDamagedError ? e.opensAt : e));
  }

  it('reads a ledger as it has been written since the first version', async () => {
    const local = memoryArea({
      'cat21:spend-ledger': {
        carriedOver: true,
        accounts: { 'e87a850b:0': { dayKey: '2026-12-12', sats: 700 } },
      },
    });
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    expect(await ledger.spentToday(ACCOUNT)).toBe(700);
    expect(local.set).not.toHaveBeenCalled();
  });

  it.each([
    ['a text', 'corrupt'],
    ['nothing at all', null],
    ['a list', []],
    ['no accounts', { carriedOver: true }],
    [
      'a total of the wrong kind',
      { carriedOver: true, accounts: { [ACCOUNT]: { dayKey: FOUND, sats: '9' } } },
    ],
    ['an earlier day in it', { accounts: { [ACCOUNT]: { dayKey: '2026-12-01', sats: 1 } } }],
    [
      'a day the calendar does not have',
      { accounts: { [ACCOUNT]: { dayKey: '2027-02-31', sats: 1 } } },
    ],
  ])('%s: marked once with the day it was found on, and left as it is', async (_, stored) => {
    const local = damagedArea(stored);
    const clock = clockAt(AT_NOON);
    const ledger = createSpendLedger({ local, now: clock.now });
    expect(await refusals(ledger)).toEqual([OPENS, OPENS]);
    clock.set('2026-12-13T12:00:00Z');
    expect(await refusals(ledger)).toEqual([OPENS, OPENS]);
    expect(local.store.get(SPEND_LEDGER_DAMAGED_KEY)).toEqual({ day: FOUND });
    expect(local.store.get(SPEND_LEDGER_KEY)).toEqual(stored);
    expect(local.set).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'in an account',
      {
        accounts: {
          [ACCOUNT]: { dayKey: '2026-12-20', sats: 1 },
          [OTHER]: { dayKey: '2026-12-13' },
        },
      },
    ],
    ['in a text', 'x{"dayKey":"2026-12-20","sats'],
  ])('a later day still readable %s counts instead', async (_, stored) => {
    const local = damagedArea(stored);
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    const opens = Date.parse('2026-12-22T00:00:00.000Z');
    expect(await refusals(ledger)).toEqual([opens, opens]);
    expect(local.store.get(SPEND_LEDGER_DAMAGED_KEY)).toEqual({ day: '2026-12-20' });
  });

  it.each([SPEND_LEDGER_KEY, SPEND_LEDGER_DAMAGED_KEY])(
    'storage that does not answer for %s marks nothing and begins nothing',
    async key => {
      const local = damagedArea('corrupt', { day: '2026-12-01' });
      const get = local.get.getMockImplementation();
      local.get.mockImplementation(asked =>
        asked === key || !get ? Promise.reject(new Error('no answer')) : get(asked)
      );
      const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
      expect(await refusals(ledger)).toEqual([
        new SpendLedgerError('read-failed'),
        new SpendLedgerError('read-failed'),
      ]);
      expect(local.set).not.toHaveBeenCalled();
    }
  );

  it('stays locked to the last moment of the day after, and a new one begins with the next', async () => {
    const local = damagedArea('corrupt', { day: FOUND });
    const clock = clockAt('2026-12-13T23:59:59.999Z');
    const ledger = createSpendLedger({ local, now: clock.now });
    expect(await refusals(ledger)).toEqual([OPENS, OPENS]);
    expect(local.set).not.toHaveBeenCalled();
    clock.set('2026-12-14T00:00:00.000Z');
    expect(await ledger.spentToday(ACCOUNT)).toBe(0);
    expect(local.set.mock.calls).toEqual([
      [
        {
          [SPEND_LEDGER_KEY]: { carriedOver: true, accounts: {} },
          [SPEND_LEDGER_DAMAGED_KEY]: { day: null },
        },
      ],
    ]);
    expect(await ledger.book(ACCOUNT, 300)).toBe(300);
    // Set back afterwards: the new ledger counts, nothing is locked again.
    clock.set(AT_NOON);
    expect(await ledger.spentToday(ACCOUNT)).toBe(300);
  });

  it('a clock set back keeps it locked, with the same day', async () => {
    const local = damagedArea('corrupt', { day: FOUND });
    const ledger = createSpendLedger({ local, now: clockAt('2026-11-01T12:00:00Z').now });
    expect(await refusals(ledger)).toEqual([OPENS, OPENS]);
    expect(local.set).not.toHaveBeenCalled();
  });

  it.each([['a text'], [{ day: 'soon' }], [{ day: '2026-02-31' }], [{}], [null]])(
    'a mark that reads %j counts as set today',
    async mark => {
      const local = memoryArea({ ...carried(), [SPEND_LEDGER_DAMAGED_KEY]: mark });
      const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
      expect(await refusals(ledger)).toEqual([OPENS, OPENS]);
      expect(local.store.get(SPEND_LEDGER_DAMAGED_KEY)).toEqual({ day: FOUND });
    }
  );

  it.each(['fails', 'is lost'])(
    'a mark whose write %s: locked, the earliest end named',
    async how => {
      const local = damagedArea();
      local.set.mockImplementation(() =>
        how === 'fails' ? Promise.reject(new Error('full')) : Promise.resolve()
      );
      const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
      expect(await refusals(ledger)).toEqual([{ atLeast: OPENS }, { atLeast: OPENS }]);
      expect(local.set).toHaveBeenCalledTimes(2);
    }
  );

  it.each([
    ['the last moment of a day', '2026-12-12T23:59:59.999Z', '2026-12-14T00:00:00.000Z'],
    ['the first moment of the next', '2026-12-13T00:00:00.000Z', '2026-12-15T00:00:00.000Z'],
  ])('found in %s, not stored: it opens no earlier than named', async (_, found, opens) => {
    const local = damagedArea();
    const clock = clockAt(found);
    const ledger = createSpendLedger({ local, now: clock.now });
    local.set.mockRejectedValueOnce(new Error('full'));
    const named: unknown = await ledger.spentToday(ACCOUNT).catch((e: unknown) => e);
    expect(named).toMatchObject({ opensAt: { atLeast: Date.parse(opens) } });
    // Stored by the next read, in the same moment: the earliest it can be.
    expect(await refusals(ledger)).toEqual([Date.parse(opens), Date.parse(opens)]);
    clock.set(new Date(Date.parse(opens) - 1).toISOString());
    expect(await refusals(ledger)).toEqual([Date.parse(opens), Date.parse(opens)]);
    clock.set(opens);
    expect(await ledger.spentToday(ACCOUNT)).toBe(0);
  });

  it('a mark that lands late, after midnight: no day is named while it is open', async () => {
    vi.useFakeTimers();
    try {
      const local = damagedArea();
      const clock = clockAt('2026-12-12T23:59:59.000Z');
      const ledger = createSpendLedger({ local, now: clock.now });
      const answers: (() => void)[] = [];
      local.set.mockImplementationOnce(
        items =>
          new Promise(resolve => {
            answers.push(() => {
              for (const [key, value] of Object.entries(items)) local.store.set(key, value);
              resolve();
            });
          })
      );
      const first = ledger.spentToday(ACCOUNT).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await first).toMatchObject({ opensAt: { atLeast: OPENS } });
      clock.set('2026-12-13T00:00:04.000Z');
      expect(await refusals(ledger)).toEqual([null, null]);
      answers[0]();
      await vi.advanceTimersByTimeAsync(0);
      expect(await refusals(ledger)).toEqual([OPENS, OPENS]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a readable ledger under the key by then: the mark counts to its end, then that ledger', async () => {
    const accounts = { [ACCOUNT]: { dayKey: '2026-12-14', sats: 900 } };
    const local = memoryArea({ ...carried(accounts), [SPEND_LEDGER_DAMAGED_KEY]: { day: FOUND } });
    const clock = clockAt(AT_NOON);
    const ledger = createSpendLedger({ local, now: clock.now });
    expect(await refusals(ledger)).toEqual([OPENS, OPENS]);
    clock.set('2026-12-14T00:00:00Z');
    expect(await ledger.spentToday(ACCOUNT)).toBe(900);
    expect(local.store.get(SPEND_LEDGER_DAMAGED_KEY)).toEqual({ day: null });
  });

  it('that ledger counts per account, for its own day and against the limit of the day', async () => {
    const local = memoryArea({
      ...carried({
        [ACCOUNT]: { dayKey: '2026-12-14', sats: 900 },
        [OTHER]: { dayKey: '2026-12-13', sats: 50 },
      }),
      [SPEND_LEDGER_DAMAGED_KEY]: { day: FOUND },
    });
    const ledger = createSpendLedger({ local, now: () => new Date(OPENS) });
    function withinLimit(spent: number, sats: number) {
      return Promise.resolve(spent + sats <= 1_000);
    }
    await expect(ledger.bookIfAllowed(ACCOUNT, 101, withinLimit)).rejects.toEqual(
      new SpendLedgerError('over-limit')
    );
    expect(await ledger.bookIfAllowed(ACCOUNT, 100, withinLimit)).toBe(1_000);
    // Its booking is of the day before.
    expect(await ledger.spentToday(OTHER)).toBe(0);
    expect(await ledger.bookIfAllowed(OTHER, 1_000, withinLimit)).toBe(1_000);
    expect(await ledger.spentToday(ACCOUNT)).toBe(1_000);
  });

  it.each([
    ['a total of the wrong kind', { dayKey: '2026-12-14', sats: '50' }],
    ['a day the calendar does not have', { dayKey: '2026-02-31', sats: 50 }],
  ])('one entry with %s: nothing of that ledger goes on', async (_, entry) => {
    const accounts = { [ACCOUNT]: { dayKey: '2026-12-14', sats: 900 }, [OTHER]: entry };
    const local = damagedArea({ carriedOver: true, accounts }, { day: FOUND });
    const ledger = createSpendLedger({ local, now: () => new Date(OPENS) });
    expect(await ledger.spentToday(ACCOUNT)).toBe(0);
    expect(local.store.get(SPEND_LEDGER_KEY)).toEqual({ carriedOver: true, accounts: {} });
  });

  it.each([
    ['a day the calendar does not have, before today', { dayKey: '2026-02-31', sats: 900 }],
    ['a day the calendar does not have, after today', { dayKey: '2026-12-99', sats: 900 }],
    ['an amount below zero', { dayKey: FOUND, sats: -1 }],
    ['an amount that is not whole', { dayKey: FOUND, sats: 1.5 }],
    ['more than all bitcoin', { dayKey: FOUND, sats: 2_100_000_000_000_001 }],
    ['more than a number holds exactly', { dayKey: FOUND, sats: 2 ** 53 }],
    ['an amount that is no number', { dayKey: FOUND, sats: Number.NaN }],
    ['an amount without end', { dayKey: FOUND, sats: Number.POSITIVE_INFINITY }],
    ['a text as amount', { dayKey: FOUND, sats: '900' }],
  ])('%s is damage, also in the entry of another account', async (_, entry) => {
    const accounts = { [ACCOUNT]: { dayKey: FOUND, sats: 5 }, [OTHER]: entry };
    const ledger = createSpendLedger({
      local: damagedArea({ carriedOver: true, accounts }),
      now: clockAt(AT_NOON).now,
    });
    expect(await refusals(ledger)).toEqual([OPENS, OPENS]);
  });

  it('a later day is no damage: it counts until then', async () => {
    const local = memoryArea(carried({ [ACCOUNT]: { dayKey: '2026-12-20', sats: 900 } }));
    const clock = clockAt(AT_NOON);
    const ledger = createSpendLedger({ local, now: clock.now });
    expect(await ledger.spentToday(ACCOUNT)).toBe(900);
    expect(await ledger.book(ACCOUNT, 50)).toBe(950);
    clock.set('2026-12-20T23:59:59.999Z');
    expect(await ledger.spentToday(ACCOUNT)).toBe(950);
    expect(local.store.get(SPEND_LEDGER_DAMAGED_KEY)).toBeUndefined();
  });

  it('two sound amounts whose sum is more than all bitcoin: refused, nothing booked', async () => {
    const all = 2_100_000_000_000_000;
    const local = memoryArea(carried({ [ACCOUNT]: { dayKey: FOUND, sats: all } }));
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    await expect(ledger.book(ACCOUNT, all)).rejects.toEqual(new SpendLedgerError('invalid-amount'));
    expect(await ledger.spentToday(ACCOUNT)).toBe(all);
    expect(local.set).not.toHaveBeenCalled();
  });

  it('an old total with a day the calendar does not have is not left out in silence', async () => {
    const local = memoryArea(legacyRoot({ [ACCOUNT]: { sats: 900, dayKey: '2026-12-99' } }));
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    expect(await refusals(ledger)).toEqual([new SpendLedgerError('persist-failed'), OPENS]);
  });

  it('a mark that cannot be read but names a later day counts as set on that day', async () => {
    const local = memoryArea({ ...carried(), [SPEND_LEDGER_DAMAGED_KEY]: ['2026-12-20'] });
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    const opens = Date.parse('2026-12-22T00:00:00.000Z');
    expect(await refusals(ledger)).toEqual([opens, opens]);
    expect(local.store.get(SPEND_LEDGER_DAMAGED_KEY)).toEqual({ day: '2026-12-20' });
  });

  it('storage that does not answer is no damage: refused, and nobody is asked to go on', async () => {
    const local = damagedArea('corrupt', { day: FOUND });
    const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
    local.get.mockRejectedValueOnce(new Error('no answer'));
    const goOn = vi.fn(() => Promise.resolve());
    await expect(
      ledger.bookIfAllowed(ACCOUNT, 1, () => Promise.resolve(true), undefined, goOn)
    ).rejects.toEqual(new SpendLedgerError('read-failed'));
    expect(goOn).not.toHaveBeenCalled();
    expect(local.set).not.toHaveBeenCalled();
  });

  it('a question whether to go on that is never answered ends in time, and the next one runs', async () => {
    vi.useFakeTimers();
    try {
      const local = damagedArea('corrupt', { day: FOUND });
      const ledger = createSpendLedger({ local, now: clockAt(AT_NOON).now });
      function pay(goOn: () => Promise<void>) {
        return ledger
          .bookIfAllowed(ACCOUNT, 1, () => Promise.resolve(true), undefined, goOn)
          .catch((e: unknown) => e);
      }
      const unanswered = pay(() => new Promise(() => undefined));
      const next = pay(() => Promise.resolve());
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await unanswered).toBeInstanceOf(Error);
      expect(await next).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('a new ledger that is not stored once the lock is over', () => {
    const AFTER = new Date(OPENS + DAY);
    const notStored = { reason: 'persist-failed' };
    function area(...landing: string[]) {
      const local = damagedArea('corrupt', { day: FOUND });
      local.set.mockImplementationOnce(items => {
        for (const key of landing) local.store.set(key, items[key]);
        return landing.length ? Promise.resolve() : Promise.reject(new Error('full'));
      });
      return local;
    }

    it.each([
      ['the write fails', []],
      ['nothing of it lands', ['none']],
      ['the end of the mark does not land', [SPEND_LEDGER_KEY]],
    ])('%s: refused also for one who may go on, and the next one counts', async (_, landing) => {
      const ledger = createSpendLedger({ local: area(...landing), now: () => AFTER });
      const goOn = vi.fn(() => Promise.resolve());
      function pay() {
        return ledger.bookIfAllowed(ACCOUNT, 20_000, () => Promise.resolve(true), undefined, goOn);
      }
      await expect(pay()).rejects.toMatchObject(notStored);
      expect(await pay()).toBe(20_000);
      expect(await ledger.spentToday(ACCOUNT)).toBe(20_000);
      expect(goOn).not.toHaveBeenCalled();
    });

    it('storage does not answer when it is read back: refused, and the next one counts', async () => {
      const local = damagedArea('corrupt', { day: FOUND });
      const ledger = createSpendLedger({ local, now: () => AFTER });
      const { get } = local;
      const read = get.getMockImplementation();
      let isWritten = false;
      get.mockImplementation(key => {
        if (local.set.mock.calls.length === 1 && !isWritten) {
          isWritten = true;
          return Promise.reject(new Error('no answer'));
        }
        return read ? read(key) : Promise.resolve({});
      });
      const goOn = vi.fn(() => Promise.resolve());
      function pay() {
        return ledger.bookIfAllowed(ACCOUNT, 20_000, () => Promise.resolve(true), undefined, goOn);
      }
      await expect(pay()).rejects.toMatchObject(notStored);
      expect(await pay()).toBe(20_000);
      expect(goOn).not.toHaveBeenCalled();
    });

    it('two payments at once: the first is refused, the second is in the new ledger', async () => {
      const ledger = createSpendLedger({ local: area(), now: () => AFTER });
      const goOn = vi.fn(() => Promise.resolve());
      const [first, second] = await Promise.allSettled(
        [20_000, 300].map(sats =>
          ledger.bookIfAllowed(ACCOUNT, sats, () => Promise.resolve(true), undefined, goOn)
        )
      );
      expect(first).toMatchObject({ status: 'rejected', reason: notStored });
      expect(second).toEqual({ status: 'fulfilled', value: 300 });
      expect(await ledger.spentToday(ACCOUNT)).toBe(300);
      expect(goOn).not.toHaveBeenCalled();
    });

    it('the write lands late: refused until it is answered, then counted from zero', async () => {
      vi.useFakeTimers();
      try {
        const local = damagedArea('corrupt', { day: FOUND });
        const answers: (() => void)[] = [];
        local.set.mockImplementationOnce(
          items =>
            new Promise(resolve => {
              answers.push(() => {
                for (const [key, value] of Object.entries(items)) local.store.set(key, value);
                resolve();
              });
            })
        );
        const ledger = createSpendLedger({ local, now: () => AFTER });
        const goOn = vi.fn(() => Promise.resolve());
        function pay() {
          return ledger
            .bookIfAllowed(ACCOUNT, 20_000, () => Promise.resolve(true), undefined, goOn)
            .catch((e: unknown) => e);
        }
        const first = pay();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(await first).toMatchObject(notStored);
        expect(await pay()).toMatchObject(notStored);
        answers[0]();
        await vi.advanceTimersByTimeAsync(0);
        expect(await pay()).toBe(20_000);
        expect(await ledger.spentToday(ACCOUNT)).toBe(20_000);
        expect(goOn).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
