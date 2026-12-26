import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AGENT_LIMITS_KEY,
  AGENT_LIMITS_MOVED_KEY,
  AGENT_MODE_OFF_KEY,
  agentModeOffKey,
  noAgentLimits,
} from '@shared/storage/agent-limits-keys';
import { SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';

import { createAgentLimits } from './agent-limits';
import { createOneAtATime } from './one-at-a-time';
import { createSpendLedger } from './spend-ledger';

/** The limits, the ledger and their one order, on storage that answers late or not at all. */
const ACCOUNT = 'e87a850b:0';
const OTHER = 'e87a850b:1';
const ROOT = 'persist:root';
const LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
const TIGHTER = { ...LIMITS, maxSpendPerActionSats: 5 };
const TIGHTEST = { ...LIMITS, maxSpendPerActionSats: 1 };
const OFF_BESIDE = agentModeOffKey(ACCOUNT);
const NO_LIMITS = { accounts: {}, toCheck: [] };
/** One day for every booking, however late the test runs. */
const NOON = new Date('2026-12-12T12:00:00Z');
/** Longer than any call to storage may take. */
const LONG_MS = 600_000;

type Items = Record<string, unknown>;
function off(limits: AgentPolicy) {
  return { ...limits, enabled: false };
}

function area(initial: Items = {}) {
  const store = new Map(Object.entries(initial));
  /** A read answers with what was there when it was asked, after this. */
  const answer: { after(keys: string[]): Promise<void> | undefined } = { after: () => undefined };
  /** The writes that wait: each `land` stores one and answers it. */
  const waiting: { items: Items; land(): void }[] = [];
  const write: { waits(items: Items): boolean } = { waits: () => false };
  function put(items: Items) {
    for (const [key, value] of Object.entries(items)) store.set(key, structuredClone(value));
  }
  return {
    store,
    answer,
    waiting,
    write,
    put,
    async get(keys: string | string[]) {
      const asked = [keys].flat();
      const items = Object.fromEntries(
        asked.filter(key => store.has(key)).map(key => [key, structuredClone(store.get(key))])
      );
      await answer.after(asked);
      return items;
    },
    set(items: Items) {
      if (!write.waits(items)) {
        put(items);
        return Promise.resolve();
      }
      return new Promise<void>(resolve => {
        waiting.push({
          items,
          land() {
            put(items);
            resolve();
          },
        });
      });
    },
  };
}

function moved(accounts: Items) {
  return {
    [AGENT_LIMITS_KEY]: { accounts, toCheck: [], of: 'first' },
    [AGENT_LIMITS_MOVED_KEY]: 'first',
  };
}

function setUp(initial: Items = moved({ [ACCOUNT]: LIMITS, [OTHER]: LIMITS })) {
  const local = area(initial);
  const session = area();
  const oneAtATime = createOneAtATime();
  const spent = { answer: () => Promise.resolve<string[]>([]) };
  const limits = createAgentLimits({
    local,
    session,
    oneAtATime,
    accountsWithSpend: () => spent.answer(),
  });
  const ledger = createSpendLedger({ local, now: () => NOON, oneAtATime });
  /** A booking of an agent: it needs agent mode on in its turn. */
  function bookForAgent(sats = 1) {
    return ledger.bookIfAllowed(ACCOUNT, sats, async () => {
      const now = await limits.readFor(ACCOUNT);
      return typeof now === 'object' && now.enabled;
    });
  }
  return { local, session, limits, ledger, spent, bookForAgent };
}

function noAnswer() {
  return new Promise<never>(() => undefined);
}
function isEnded(work: Promise<unknown>) {
  const state = { is: false };
  function end() {
    state.is = true;
  }
  work.then(end, end);
  return state;
}
function limitsIn(store: Map<string, unknown>) {
  return store.get(AGENT_LIMITS_KEY);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('agent mode off counts from the click, before anything that waits', () => {
  type SetUp = ReturnType<typeof setUp>;
  const noAction = { ...LIMITS, allowedOperations: [] };
  const ways: [string, (wallet: SetUp) => Promise<unknown>][] = [
    ['saved in the form', ({ limits }) => limits.save(ACCOUNT, off(LIMITS), LIMITS)],
    [
      'saved in the form with another value',
      ({ limits }) => limits.save(ACCOUNT, off(TIGHTER), LIMITS),
    ],
    [
      'saved in a form opened before the limits changed',
      ({ limits }) => limits.save(ACCOUNT, off(TIGHTER), TIGHTEST),
    ],
    ['saved with no action allowed', ({ limits }) => limits.save(ACCOUNT, noAction, LIMITS)],
    ['by the button beside the form', ({ limits }) => limits.turnOff(ACCOUNT)],
    [
      'by that button while storage takes nothing',
      ({ local, limits }) => {
        const { set } = local;
        local.set = items =>
          SPEND_LEDGER_KEY in items ? set(items) : Promise.reject(new Error('full'));
        return limits.turnOff(ACCOUNT);
      },
    ],
    [
      'by removing the wallet',
      ({ local }) => {
        local.store.delete(ROOT);
        return local.set(noAgentLimits());
      },
    ],
  ];

  it.each(ways)('%s: a booking that waits does not go through', async (_, turnOff) => {
    const wallet = setUp();
    const inTurn = Promise.withResolvers<boolean>();
    const first = wallet.ledger.bookIfAllowed(ACCOUNT, 5, () => inTurn.promise);
    const waiting = wallet.bookForAgent(7);
    const turning = turnOff(wallet);
    inTurn.resolve(true);
    const [, second] = await Promise.allSettled([first, waiting, turning]);
    expect(second).toMatchObject({ status: 'rejected', reason: { reason: 'over-limit' } });
  });

  it.each(ways.slice(0, 6))('%s: a read says so at once', async (_, turnOff) => {
    const wallet = setUp();
    const inTurn = Promise.withResolvers<boolean>();
    const first = wallet.ledger.bookIfAllowed(ACCOUNT, 5, () => inTurn.promise);
    const turning = turnOff(wallet);
    expect(await wallet.limits.readFor(ACCOUNT)).toMatchObject({ enabled: false });
    expect(await wallet.limits.readFor(OTHER)).toMatchObject({ enabled: true });
    inTurn.resolve(true);
    await Promise.allSettled([first, turning]);
  });

  it('limits that cannot be read: off is there once they can', async () => {
    const wallet = setUp(moved({ [ACCOUNT]: { damaged: true } }));
    const inTurn = Promise.withResolvers<boolean>();
    const first = wallet.ledger.bookIfAllowed(ACCOUNT, 5, () => inTurn.promise);
    const waiting = wallet.bookForAgent(7);
    const turning = wallet.limits.turnOff(ACCOUNT);
    wallet.local.put({
      [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT]: LIMITS }, toCheck: [], of: 'first' },
    });
    inTurn.resolve(true);
    const [, second, answer] = await Promise.allSettled([first, waiting, turning]);
    expect(second.status).toBe('rejected');
    expect(answer).toMatchObject({ value: { outcome: 'stored' } });
  });

  it.each([
    ['', false],
    [', also when its own entry is not', true],
  ])('a value changed in the same save is stored with it%s', async (_, isEntryRefused) => {
    const { local, limits } = setUp();
    const { set } = local;
    if (isEntryRefused) {
      local.set = items => (OFF_BESIDE in items ? Promise.reject(new Error('full')) : set(items));
    }
    expect(await limits.save(ACCOUNT, off(TIGHTER), LIMITS)).toEqual({ outcome: 'stored' });
    expect(await limits.readFor(ACCOUNT)).toEqual(off(TIGHTER));
  });

  it('limits without an action are answered as off', async () => {
    const { limits } = setUp();
    await limits.save(ACCOUNT, noAction, LIMITS);
    expect(await limits.readFor(ACCOUNT)).toEqual(off(noAction));
  });
});

describe('storage that does not answer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it.each<[string, (wallet: ReturnType<typeof setUp>) => unknown]>([
    [
      'the ledger is not read',
      ({ local, bookForAgent }) => {
        local.answer.after = keys => (keys.includes(SPEND_LEDGER_KEY) ? noAnswer() : undefined);
        return isEnded(bookForAgent());
      },
    ],
    [
      'the ledger is not written',
      ({ local, bookForAgent }) => {
        local.write.waits = items => SPEND_LEDGER_KEY in items;
        return isEnded(bookForAgent());
      },
    ],
    [
      'the check of a booking has no answer',
      ({ ledger }) => isEnded(ledger.bookIfAllowed(ACCOUNT, 5, noAnswer)),
    ],
  ])('%s: a save has its turn', async (_, start) => {
    const wallet = setUp();
    const booking = start(wallet);
    const saving = wallet.limits.save(ACCOUNT, TIGHTER, LIMITS);
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(await saving).toEqual({ outcome: 'stored' });
    expect(booking).toEqual({ is: true });
  });

  it('the move: a read ends, and the next one moves', async () => {
    const { limits, spent } = setUp({
      [ROOT]: { agentPolicy: { policies: { [ACCOUNT]: LIMITS } } },
    });
    spent.answer = noAnswer;
    const read = isEnded(limits.read());
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(read.is).toBe(true);
    spent.answer = () => Promise.resolve([]);
    expect(await limits.readFor(ACCOUNT)).toEqual(off(LIMITS));
  });

  it.each(['local', 'session'] as const)('a read of the limits (%s) ends', async name => {
    const { [name]: storage, limits } = setUp();
    storage.answer.after = noAnswer;
    const read = isEnded(limits.readFor(ACCOUNT));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(read.is).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(read.is).toBe(true);
    storage.answer.after = () => undefined;
    expect(await limits.readFor(ACCOUNT)).toEqual(LIMITS);
  });

  it('a check that says yes after its time books nothing', async () => {
    const { local, ledger } = setUp();
    const check = Promise.withResolvers<boolean>();
    const booking = expect(ledger.bookIfAllowed(ACCOUNT, 5, () => check.promise)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    await booking;
    check.resolve(true);
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(await ledger.spentToday(ACCOUNT)).toBe(0);
    expect(local.store.get(SPEND_LEDGER_KEY)).toEqual({ carriedOver: true, accounts: {} });
  });
});

describe('a write that lands after its time', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  /** A booking that is being checked has the turn until `end`. */
  function takeTurn({ ledger }: Pick<ReturnType<typeof setUp>, 'ledger'>) {
    const check = Promise.withResolvers<boolean>();
    const booking = ledger.bookIfAllowed(ACCOUNT, 1, () => check.promise);
    return {
      end() {
        check.resolve(true);
        return booking;
      },
    };
  }
  /** Starts `work` with a write that waits, and lets its time run out. */
  async function giveUp<T>(
    target: ReturnType<typeof area>,
    waits: (items: Items) => boolean,
    work: () => Promise<T>
  ) {
    let isFirst = true;
    target.write.waits = items => {
      const isWaiting = isFirst && waits(items);
      if (isWaiting) isFirst = false;
      return isWaiting;
    };
    const ending = Promise.allSettled([work()]);
    await vi.advanceTimersByTimeAsync(LONG_MS);
    await ending;
    expect(target.waiting).toHaveLength(1);
    return target.waiting[0];
  }

  it('limits: the ones saved since stay, for a read and in storage', async () => {
    const { local, limits } = setUp();
    const late = await giveUp(
      local,
      items => AGENT_LIMITS_KEY in items,
      () => limits.save(ACCOUNT, TIGHTER, LIMITS)
    );
    expect(await limits.save(ACCOUNT, TIGHTEST, LIMITS)).toEqual({ outcome: 'stored' });
    late.land();
    expect(await limits.readFor(ACCOUNT)).toEqual(TIGHTEST);
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(limitsIn(local.store)).toMatchObject({ accounts: { [ACCOUNT]: TIGHTEST } });
    expect(await limits.readFor(ACCOUNT)).toEqual(TIGHTEST);
  });

  it('limits that were said not to be saved do not count after all', async () => {
    const { local, limits } = setUp();
    const late = await giveUp(
      local,
      items => AGENT_LIMITS_KEY in items,
      () => limits.save(ACCOUNT, TIGHTER, LIMITS)
    );
    late.land();
    expect(await limits.readFor(ACCOUNT)).toEqual(LIMITS);
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(limitsIn(local.store)).toMatchObject({ accounts: { [ACCOUNT]: LIMITS } });
  });

  it('beside a mark that is no text they still cannot be read, here and in storage', async () => {
    const wallet = setUp({ ...moved({ [ACCOUNT]: LIMITS }), [AGENT_LIMITS_MOVED_KEY]: true });
    const { local, session, limits } = wallet;
    const late = await giveUp(
      local,
      items => AGENT_LIMITS_KEY in items,
      () => limits.save(ACCOUNT, TIGHTER, 'unreadable')
    );
    late.land();
    expect(await limits.readFor(ACCOUNT)).toBe('unreadable');
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(JSON.stringify(limitsIn(local.store))).not.toContain(ACCOUNT);
    const next = createAgentLimits({
      local,
      session,
      oneAtATime: createOneAtATime(),
      accountsWithSpend: () => Promise.resolve([]),
    });
    expect(await next.readFor(ACCOUNT)).toBe('unreadable');
  });

  it('limits are put right in their turn, not beside a booking that is being checked', async () => {
    const { local, limits, ledger } = setUp();
    const late = await giveUp(
      local,
      items => AGENT_LIMITS_KEY in items,
      () => limits.save(ACCOUNT, TIGHTER, LIMITS)
    );
    const turn = takeTurn({ ledger });
    await vi.advanceTimersByTimeAsync(0);
    const set = vi.spyOn(local, 'set');
    late.land();
    await vi.advanceTimersByTimeAsync(100);
    expect(set).not.toHaveBeenCalled();
    await turn.end();
    await vi.advanceTimersByTimeAsync(100);
    expect(limitsIn(local.store)).toMatchObject({ accounts: { [ACCOUNT]: LIMITS } });
  });

  it('limits: a removed wallet does not get them back', async () => {
    const { local, limits } = setUp();
    const late = await giveUp(
      local,
      items => AGENT_LIMITS_KEY in items,
      () => limits.save(ACCOUNT, TIGHTER, LIMITS)
    );
    const removed = noAgentLimits();
    local.put(removed);
    late.land();
    expect(await limits.readFor(ACCOUNT)).toBe('none');
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(limitsIn(local.store)).toEqual({
      ...NO_LIMITS,
      othersUnreadable: false,
      of: local.store.get(AGENT_LIMITS_MOVED_KEY),
      revision: expect.any(String),
    });
    expect(local.store.get(AGENT_LIMITS_MOVED_KEY)).toBe(removed[AGENT_LIMITS_MOVED_KEY]);
  });

  it('the move: agent mode that is held off is stored as off, whatever becomes of the hold', async () => {
    const { local, session, limits } = setUp({
      [ROOT]: { agentPolicy: { policies: { [ACCOUNT]: LIMITS } } },
    });
    const late = await giveUp(
      local,
      items => AGENT_LIMITS_MOVED_KEY in items,
      () => limits.readFor(ACCOUNT)
    );
    late.land();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    session.store.set(AGENT_MODE_OFF_KEY, [ACCOUNT]);
    const answers: unknown[] = [];
    await giveUp(
      session,
      items => AGENT_MODE_OFF_KEY in items,
      async () => answers.push(await limits.save(ACCOUNT, TIGHTER, off(LIMITS)))
    );
    expect(answers).toEqual([{ outcome: 'saved-agent-mode-stays-off' }]);
    expect(local.store.get(OFF_BESIDE)).toBe(true);
  });

  it('the move: a first one that lands during a save is no removal, off is stored', async () => {
    const { local, session, limits } = setUp({
      [ROOT]: { agentPolicy: { policies: { [ACCOUNT]: LIMITS } } },
    });
    const late = await giveUp(
      local,
      items => AGENT_LIMITS_MOVED_KEY in items,
      () => limits.readFor(ACCOUNT)
    );
    expect(await limits.readFor(ACCOUNT)).toEqual(off(LIMITS));
    const mark = local.store.get(AGENT_LIMITS_MOVED_KEY);
    session.store.set(AGENT_MODE_OFF_KEY, [ACCOUNT]);
    let hasLanded = false;
    local.write.waits = items => {
      // Right after the save wrote its limits.
      if (AGENT_LIMITS_KEY in items && !hasLanded) {
        hasLanded = true;
        queueMicrotask(late.land);
      }
      return false;
    };
    expect(await limits.save(ACCOUNT, TIGHTER, off(LIMITS))).toEqual({
      outcome: 'agent-mode-stays-off',
    });
    expect(hasLanded).toBe(true);
    expect(local.store.get(OFF_BESIDE)).toBe(true);
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(local.store.get(AGENT_LIMITS_MOVED_KEY)).toBe(mark);
  });

  it('limits: agent mode turned off since stays off, and its entry is not touched', async () => {
    const { local, limits } = setUp();
    const late = await giveUp(
      local,
      items => AGENT_LIMITS_KEY in items,
      () => limits.save(ACCOUNT, TIGHTER, LIMITS)
    );
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'stored' });
    const set = vi.spyOn(local, 'set');
    late.land();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(set.mock.calls.map(([items]) => Object.keys(items))).toEqual([[AGENT_LIMITS_KEY]]);
    expect(await limits.readFor(ACCOUNT)).toEqual(off(LIMITS));
  });

  it('the end of off: off that was asked for since stays, for a read and in storage', async () => {
    const { local, limits, ledger } = setUp();
    await limits.turnOff(ACCOUNT);
    const late = await giveUp(
      local,
      items => items[OFF_BESIDE] === false,
      () => limits.save(ACCOUNT, TIGHTER, off(LIMITS))
    );
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'stored' });
    // It is not put right in storage while another step has the turn.
    const turn = takeTurn({ ledger });
    late.land();
    expect(await limits.readFor(ACCOUNT)).toEqual(off(TIGHTER));
    expect(local.store.get(OFF_BESIDE)).toBe(false);
    await turn.end();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(local.store.get(OFF_BESIDE)).toBe(true);
  });

  it('the end of off: put right in storage although no page and no agent reads', async () => {
    const { local, limits } = setUp();
    await limits.turnOff(ACCOUNT);
    const late = await giveUp(
      local,
      items => items[OFF_BESIDE] === false,
      () => limits.save(ACCOUNT, TIGHTER, off(LIMITS))
    );
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'stored' });
    late.land();
    expect(local.store.get(OFF_BESIDE)).toBe(false);
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(local.store.get(OFF_BESIDE)).toBe(true);
  });

  it('the hold for the time the browser is open: put right without a read too', async () => {
    const { local, session, limits } = setUp();
    const stored = local.set;
    local.set = () => Promise.reject(new Error('full'));
    await limits.turnOff(ACCOUNT);
    // The limits are stored and off is not, so it stays held.
    local.set = items =>
      items[OFF_BESIDE] === true ? Promise.reject(new Error('full')) : stored(items);
    const late = await giveUp(
      session,
      () => true,
      () => limits.save(ACCOUNT, TIGHTER, off(LIMITS))
    );
    local.set = () => Promise.reject(new Error('full'));
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'agent-mode-off-for-now' });
    late.land();
    expect(session.store.get(AGENT_MODE_OFF_KEY)).toEqual([]);
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(session.store.get(AGENT_MODE_OFF_KEY)).toEqual([ACCOUNT]);
  });

  it('the hold for the time the browser is open: the newer one stays', async () => {
    const { local, session, limits } = setUp();
    const stored = local.set;
    local.set = () => Promise.reject(new Error('full'));
    await limits.turnOff(ACCOUNT);
    // The limits are stored and off is not, so it stays held.
    local.set = items =>
      items[OFF_BESIDE] === true ? Promise.reject(new Error('full')) : stored(items);
    const late = await giveUp(
      session,
      () => true,
      () => limits.save(ACCOUNT, TIGHTER, off(LIMITS))
    );
    local.set = () => Promise.reject(new Error('full'));
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'agent-mode-off-for-now' });
    late.land();
    expect(await limits.readFor(ACCOUNT)).toMatchObject({ enabled: false });
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(session.store.get(AGENT_MODE_OFF_KEY)).toEqual([ACCOUNT]);
  });

  it('a booking: nothing more is booked until it is answered, and then it counts', async () => {
    const { local, ledger, bookForAgent } = setUp();
    const late = await giveUp(
      local,
      items => {
        const stored = items[SPEND_LEDGER_KEY];
        return stored !== undefined && JSON.stringify(stored).includes(ACCOUNT);
      },
      () => bookForAgent(7)
    );
    await expect(ledger.book(ACCOUNT, 5)).rejects.toMatchObject({ reason: 'persist-failed' });
    late.land();
    await vi.advanceTimersByTimeAsync(0);
    expect(await ledger.book(ACCOUNT, 5)).toBe(12);
  });

  it('a booking that lands while the next one is checked is not written over', async () => {
    const { local, ledger, bookForAgent } = setUp();
    const late = await giveUp(
      local,
      items => JSON.stringify(items[SPEND_LEDGER_KEY] ?? {}).includes(ACCOUNT),
      () => bookForAgent(7)
    );
    const next = ledger.bookIfAllowed(ACCOUNT, 5, async () => {
      late.land();
      await vi.advanceTimersByTimeAsync(0);
      return true;
    });
    await expect(next).rejects.toMatchObject({ reason: 'persist-failed' });
    late.land();
    await vi.advanceTimersByTimeAsync(0);
    expect(await ledger.spentToday(ACCOUNT)).toBe(7);
  });
});

describe('a read that began before a change', () => {
  /** The next read that asks for `key` waits for its answer. */
  function slowRead(target: ReturnType<typeof area>, key: string) {
    const slow = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    target.answer.after = keys => {
      if (!keys.includes(key)) return undefined;
      target.answer.after = () => undefined;
      asked.resolve();
      return slow.promise;
    };
    return { asked: asked.promise, answer: () => slow.resolve() };
  }

  const turnOffs: [string, (limits: ReturnType<typeof setUp>['limits']) => Promise<unknown>][] = [
    ['the button', limits => limits.turnOff(ACCOUNT)],
    ['the form', limits => limits.save(ACCOUNT, off(LIMITS), LIMITS)],
  ];
  it.each(
    turnOffs.flatMap(([name, turnOff]) => [
      { name, turnOff, area: 'session' as const, key: AGENT_MODE_OFF_KEY },
      { name, turnOff, area: 'local' as const, key: AGENT_LIMITS_KEY },
      { name, turnOff, area: 'local' as const, key: OFF_BESIDE },
    ])
  )('off by $name is in its answer ($area, $key)', async ({ turnOff, area: slow, key }) => {
    const wallet = setUp();
    const { asked, answer } = slowRead(wallet[slow], key);
    const read = wallet.limits.readFor(ACCOUNT);
    await asked;
    expect(await turnOff(wallet.limits)).toEqual({ outcome: 'stored' });
    answer();
    expect(await read).toMatchObject({ enabled: false });
  });

  it.each([AGENT_LIMITS_KEY, OFF_BESIDE])(
    'old limits that were off are never on while new ones are saved (%s)',
    async key => {
      const { local, limits } = setUp({ ...moved({ [ACCOUNT]: LIMITS }), [OFF_BESIDE]: true });
      const { asked, answer } = slowRead(local, key);
      const read = limits.readFor(ACCOUNT);
      await asked;
      expect(await limits.save(ACCOUNT, TIGHTER, off(LIMITS))).toEqual({ outcome: 'stored' });
      answer();
      expect(await read).toEqual(TIGHTER);
    }
  );

  it('limits, mark and the entries for off come out of one call', async () => {
    const { local, limits } = setUp();
    const get = vi.spyOn(local, 'get');
    await limits.readFor(ACCOUNT);
    expect(get.mock.lastCall?.[0]).toEqual([
      AGENT_LIMITS_KEY,
      AGENT_LIMITS_MOVED_KEY,
      OFF_BESIDE,
      agentModeOffKey(OTHER),
    ]);
  });
});

describe('agent mode turned on again', () => {
  // A page reads at every change of storage, and storage answers the save after that.
  it.each<[string, 'local' | 'session', string, unknown]>([
    ['beside the limits', 'local', OFF_BESIDE, false],
    ['while the browser is open', 'session', AGENT_MODE_OFF_KEY, []],
  ])('off was held %s: a read in between waits for its end', async (_, where, key, ended) => {
    const wallet = setUp();
    const { limits } = wallet;
    const { set } = wallet.local;
    if (where === 'session') wallet.local.set = () => Promise.reject(new Error('full'));
    await limits.turnOff(ACCOUNT);
    wallet.local.set = set;
    const answer = Promise.withResolvers<void>();
    const read = Promise.withResolvers<unknown>();
    const target = wallet[where];
    const stored = target.set;
    target.set = async items => {
      await stored(items);
      if (!(key in items)) return;
      read.resolve(limits.readFor(ACCOUNT));
      await answer.promise;
    };
    const saving = limits.save(ACCOUNT, TIGHTER, off(LIMITS));
    const isRead = isEnded(read.promise);
    await vi.waitFor(() => expect(target.store.get(key)).toEqual(ended));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(isRead.is).toBe(false);
    answer.resolve();
    expect(await saving).toEqual({ outcome: 'stored' });
    expect(await read.promise).toEqual(TIGHTER);
  });
});

describe('a wallet that is removed', () => {
  it('right before the move writes: its limits do not come back', async () => {
    const { local, limits } = setUp({
      [ROOT]: { agentPolicy: { policies: { [ACCOUNT]: LIMITS }, spentToday: {} } },
    });
    let isRemoved = false;
    local.answer.after = keys => {
      if (isRemoved || keys.length !== 1 || keys[0] !== AGENT_LIMITS_MOVED_KEY) return undefined;
      // The answer "no mark yet" is on its way when the removal is stored.
      isRemoved = true;
      local.store.delete(ROOT);
      local.put(noAgentLimits());
      return undefined;
    };
    await limits.read();
    expect(isRemoved).toBe(true);
    expect(limitsIn(local.store)).toEqual({
      ...NO_LIMITS,
      of: local.store.get(AGENT_LIMITS_MOVED_KEY),
    });
  });

  it('is not a change of the old place by an older window: the limits moved stay', async () => {
    function root(limits: AgentPolicy) {
      return { agentPolicy: { policies: { [ACCOUNT]: limits } } };
    }
    const { local, limits } = setUp({ [ROOT]: root(LIMITS) });
    local.answer.after = keys => {
      if (keys.length === 1 && keys[0] === AGENT_LIMITS_MOVED_KEY)
        local.put({ [ROOT]: root(TIGHTER) });
      return undefined;
    };
    expect(await limits.readFor(ACCOUNT)).toEqual(off(LIMITS));
  });

  it('takes along that agent mode was off: restored, its new limits count', async () => {
    const { local, limits } = setUp();
    await limits.turnOff(ACCOUNT);
    local.store.delete(OFF_BESIDE);
    local.put(noAgentLimits());
    expect(await limits.readFor(ACCOUNT)).toBe('none');
    const of = local.store.get(AGENT_LIMITS_MOVED_KEY);
    local.put({ [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT]: LIMITS }, toCheck: [], of } });
    expect(await limits.readFor(ACCOUNT)).toEqual(LIMITS);
  });
});

describe('a write that lands after its service worker has ended', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOON });
  });

  /** The next service worker, which knows nothing of that write. */
  function next({ local, session }: ReturnType<typeof setUp>) {
    const oneAtATime = createOneAtATime();
    const limits = createAgentLimits({
      local,
      session,
      oneAtATime,
      accountsWithSpend: () => Promise.resolve([]),
    });
    const ledger = createSpendLedger({ local, now: () => NOON, oneAtATime });
    return {
      limits,
      bookForAgent: () =>
        ledger.bookIfAllowed(ACCOUNT, 1, async () => {
          const now = await limits.readFor(ACCOUNT);
          return typeof now === 'object' && now.enabled;
        }),
    };
  }
  /** A save with agent mode on that storage has not answered in time. */
  async function saveWithoutAnswer(wallet: ReturnType<typeof setUp>) {
    wallet.local.write.waits = items => AGENT_LIMITS_KEY in items;
    const saving = wallet.limits.save(ACCOUNT, TIGHTER, LIMITS);
    await vi.advanceTimersByTimeAsync(LONG_MS);
    await saving;
    wallet.local.write.waits = () => false;
    return wallet.local.waiting[0].items;
  }

  it.each([
    ['nobody has saved limits since', false],
    ['the next wallet has limits of its own', true],
  ])('after the wallet went, and %s: none of the old ones count', async (_, hasOwn) => {
    const wallet = setUp();
    const late = await saveWithoutAnswer(wallet);
    expect(late).toMatchObject({ [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT]: TIGHTER } } });
    wallet.local.put(noAgentLimits());
    if (hasOwn) {
      expect(await next(wallet).limits.save(ACCOUNT, TIGHTEST, 'none')).toEqual({
        outcome: 'stored',
      });
      expect(await next(wallet).limits.readFor(ACCOUNT)).toEqual(TIGHTEST);
    }
    wallet.local.put(late);

    const { limits, bookForAgent } = next(wallet);
    // Not as if there never were any: the person is asked to look at them.
    expect(await limits.readFor(ACCOUNT)).toBe('unreadable');
    await expect(bookForAgent()).rejects.toMatchObject({ reason: 'over-limit' });
    expect(await limits.save(ACCOUNT, TIGHTEST, 'unreadable')).toEqual({ outcome: 'stored' });
    expect(await next(wallet).limits.readFor(ACCOUNT)).toEqual(TIGHTEST);
  });
});

describe('a hold that cannot be read', () => {
  it('stays for every account when one more is held', async () => {
    const { local, session, limits } = setUp();
    session.store.set(AGENT_MODE_OFF_KEY, 'damaged');
    local.set = () => Promise.reject(new Error('full'));
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'agent-mode-off-for-now' });
    expect(await limits.readFor(OTHER)).toEqual(off(LIMITS));
  });

  it('ends for the account whose limits are saved, and stays for the others', async () => {
    const { session, limits } = setUp();
    session.store.set(AGENT_MODE_OFF_KEY, 'damaged');
    expect(await limits.save(ACCOUNT, TIGHTER, off(LIMITS))).toEqual({ outcome: 'stored' });
    expect(await limits.readFor(ACCOUNT)).toEqual(TIGHTER);
    expect(await limits.readFor(OTHER)).toEqual(off(LIMITS));
  });
});

describe('the request to check the limits', () => {
  it('is only gone when storage took it', async () => {
    const { local, limits } = setUp({
      [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT]: LIMITS }, toCheck: [ACCOUNT], of: 'first' },
      [AGENT_LIMITS_MOVED_KEY]: 'first',
    });
    local.set = () => Promise.resolve();
    await expect(limits.checked(ACCOUNT)).rejects.toThrow('the limits read back differ');
  });
});
