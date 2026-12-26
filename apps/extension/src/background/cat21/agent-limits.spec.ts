import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AccountLimits } from '@shared/cat21/agent-limits';
import {
  AGENT_LIMITS_KEY,
  AGENT_LIMITS_MOVED_KEY,
  AGENT_MODE_OFF_KEY,
  agentModeOffKey,
  noAgentLimits,
} from '@shared/storage/agent-limits-keys';

import { createAgentLimits } from './agent-limits';
import { createOneAtATime } from './one-at-a-time';
import { SpendLedgerError, createSpendLedger } from './spend-ledger';

const ACCOUNT = 'e87a850b:0';
const OTHER = 'e87a850b:1';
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
const OFF = { ...LIMITS, enabled: false };
const DAMAGED = { enabled: true };

/** A storage area whose keys come back in order of the alphabet, as Chrome's may. */
function area(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial));
  function sorted(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value), (_, part: unknown) =>
      typeof part === 'object' && part !== null && !Array.isArray(part)
        ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b)))
        : part
    );
  }
  return {
    store,
    get: vi.fn((keys: string | string[]) =>
      Promise.resolve(
        Object.fromEntries(
          [keys]
            .flat()
            .filter(key => store.has(key))
            .map(key => [key, sorted(store.get(key))])
        )
      )
    ),
    set: vi.fn((items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) store.set(key, sorted(value));
      return Promise.resolve();
    }),
  };
}

function root(policies: unknown, spentToday: object = {}) {
  return { 'persist:root': { agentPolicy: { policies, spentToday } } };
}
/** Limits that have moved in already. */
function moved(accounts: Record<string, unknown>, toCheck: string[] = []) {
  return {
    [AGENT_LIMITS_KEY]: { accounts, toCheck, of: 'first' },
    [AGENT_LIMITS_MOVED_KEY]: 'first',
  };
}

function setUp(initial: Record<string, unknown> = {}, spent: string[] = []) {
  const local = area(initial);
  const session = area();
  /** A new service worker on the same storage. */
  function worker() {
    return createAgentLimits({
      local,
      session,
      oneAtATime: createOneAtATime(),
      accountsWithSpend: () => Promise.resolve(spent),
    });
  }
  return { local, session, worker, limits: worker() };
}
function full() {
  return Promise.reject(new Error('full'));
}
function noAnswer() {
  return new Promise<never>(() => undefined);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the limits move into their own key', () => {
  it('with their values and agent mode off, and each person is asked to check them', async () => {
    const { local, limits } = setUp(
      root(
        { [ACCOUNT]: LIMITS, [OTHER]: OFF },
        { 'e87a850b:2': { sats: 1, dayKey: '2026-12-01' } }
      ),
      ['e87a850b:3']
    );
    expect(await limits.read()).toEqual({
      accounts: { [ACCOUNT]: OFF, [OTHER]: OFF },
      others: 'none',
      toCheck: [ACCOUNT, OTHER, 'e87a850b:3', 'e87a850b:2'],
    });
    // Limits and mark in one write, and the old place as it was.
    expect(local.set).toHaveBeenCalledTimes(1);
    expect(local.store.get('persist:root')).toEqual(
      root(
        { [ACCOUNT]: LIMITS, [OTHER]: OFF },
        { 'e87a850b:2': { sats: 1, dayKey: '2026-12-01' } }
      )['persist:root']
    );
  });

  it('once: what a page writes to the old place later does not count', async () => {
    const { local, limits, worker } = setUp(root({ [ACCOUNT]: LIMITS }));
    await limits.save(ACCOUNT, TIGHTER, OFF);
    local.store.set('persist:root', root({ [ACCOUNT]: LIMITS, [OTHER]: LIMITS })['persist:root']);
    expect(await limits.readFor(ACCOUNT)).toEqual(TIGHTER);
    expect(await worker().readFor(ACCOUNT)).toEqual(TIGHTER);
    expect(await worker().readFor(OTHER)).toBe('none');
  });

  it('reads that come together move in once', async () => {
    const { local, limits } = setUp(root({ [ACCOUNT]: LIMITS }));
    await Promise.all([limits.read(), limits.readFor(ACCOUNT), limits.read()]);
    expect(local.set).toHaveBeenCalledTimes(1);
  });

  it('a write that fails: nothing is read, and the next read starts again', async () => {
    const { local, limits } = setUp(root({ [ACCOUNT]: LIMITS }));
    local.set.mockImplementationOnce(full);
    await expect(limits.readFor(ACCOUNT)).rejects.toThrow('full');
    expect(local.store.has(AGENT_LIMITS_MOVED_KEY)).toBe(false);
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
  });

  it('a write that stores nothing: nothing is read', async () => {
    const { local, limits } = setUp(root({ [ACCOUNT]: LIMITS }));
    local.set.mockImplementationOnce(() => Promise.resolve());
    await expect(limits.readFor(ACCOUNT)).rejects.toThrow('not stored');
  });

  it.each([null, 'text', [1]])(
    'a stored wallet of another shape (%j): no mark, no limits',
    async value => {
      const { local, limits } = setUp({ 'persist:root': value });
      await expect(limits.readFor(ACCOUNT)).rejects.toThrow('cannot be read');
      expect(local.set).not.toHaveBeenCalled();
    }
  );

  it('an entry that cannot be read stays one', async () => {
    const { limits } = setUp(root({ [ACCOUNT]: DAMAGED, [OTHER]: LIMITS }));
    expect(await limits.readFor(ACCOUNT)).toBe('unreadable');
    expect(await limits.readFor(OTHER)).toEqual(OFF);
  });

  it.each([
    ['the list', root('damaged')],
    ['the whole part', { 'persist:root': { agentPolicy: 'damaged' } }],
  ])('%s cannot be read: no account reads as one without limits', async (_, initial) => {
    const { limits } = setUp(initial);
    expect(await limits.readFor(ACCOUNT)).toBe('unreadable');
    expect(await limits.save(ACCOUNT, LIMITS, 'unreadable')).toEqual({ outcome: 'stored' });
    expect(await limits.readFor(ACCOUNT)).toEqual(LIMITS);
    expect(await limits.readFor(OTHER)).toBe('unreadable');
  });

  it.each([
    ['no wallet yet', {}],
    ['a wallet without this part', { 'persist:root': { active: {} } }],
  ])('%s: no limits, nobody to ask', async (_, initial) => {
    const { limits } = setUp(initial);
    expect(await limits.read()).toEqual({ accounts: {}, others: 'none', toCheck: [] });
  });

  it('a wallet removed while they move in brings none back', async () => {
    const { local, limits } = setUp(root({ [ACCOUNT]: LIMITS }));
    const read = local.get.getMockImplementation();
    local.get.mockImplementation(async key => {
      const items = await read?.(key);
      if (key === 'persist:root') {
        local.store.delete('persist:root');
        for (const [name, value] of Object.entries(noAgentLimits())) local.store.set(name, value);
      }
      return items ?? {};
    });
    expect(await limits.readFor(ACCOUNT)).toBe('none');
    expect(await limits.readFor(ACCOUNT)).toBe('none');
  });

  it.each([
    ['gone', undefined],
    ['of another shape', { accounts: [], toCheck: [], of: 'first' }],
    ['without a mark of their own', { accounts: { [ACCOUNT]: LIMITS }, toCheck: [] }],
    ['with a mark that is no text', { accounts: { [ACCOUNT]: LIMITS }, toCheck: [], of: true }],
    ['of another mark', { accounts: { [ACCOUNT]: LIMITS }, toCheck: [], of: 'zero' }],
  ])(
    'limits that are %s with the mark there cannot be read, and the old place is not asked',
    async (_, value) => {
      const { limits } = setUp({
        ...root({ [ACCOUNT]: LIMITS }),
        ...(value ? { [AGENT_LIMITS_KEY]: value } : {}),
        [AGENT_LIMITS_MOVED_KEY]: 'first',
      });
      expect(await limits.readFor(ACCOUNT)).toBe('unreadable');
      expect(await limits.readFor(OTHER)).toBe('unreadable');
    }
  );

  it.each([true, null, 1])(
    'beside a mark that is no text (%j) none can be read, and saved ones get their own',
    async mark => {
      const { local, limits, worker } = setUp({
        [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT]: LIMITS }, toCheck: [], of: mark },
        [AGENT_LIMITS_MOVED_KEY]: mark,
      });
      expect(await limits.readFor(ACCOUNT)).toBe('unreadable');
      expect(await limits.save(ACCOUNT, TIGHTER, 'unreadable')).toEqual({ outcome: 'stored' });
      expect(await limits.readFor(ACCOUNT)).toEqual(TIGHTER);
      expect(await worker().readFor(ACCOUNT)).toEqual(TIGHTER);
      expect(local.store.get(AGENT_LIMITS_MOVED_KEY)).toEqual(expect.any(String));
    }
  );
});

describe('saving', () => {
  it.each<[string, AccountLimits, AgentPolicy]>([
    ['the first limits', 'none', LIMITS],
    ['tighter ones', LIMITS, TIGHTER],
    ['agent mode off', LIMITS, OFF],
    ['agent mode on', OFF, LIMITS],
  ])('%s: they are stored, and other accounts keep theirs', async (_, before, after) => {
    const { limits, worker, session } = setUp(
      moved({ ...(typeof before === 'object' ? { [ACCOUNT]: before } : {}), [OTHER]: TIGHTER }, [
        ACCOUNT,
        OTHER,
      ])
    );
    expect(await limits.save(ACCOUNT, after, before)).toEqual({ outcome: 'stored' });
    expect(await worker().read()).toEqual({
      accounts: { [ACCOUNT]: after, [OTHER]: TIGHTER },
      others: 'none',
      toCheck: [OTHER],
    });
    expect(session.store.get(AGENT_MODE_OFF_KEY) ?? []).toEqual([]);
  });

  it('two windows: the second is told what the first has stored, and stores nothing', async () => {
    const { limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    const looser = { ...LIMITS, dailyCapSats: 900_000 };
    expect(
      await Promise.all([
        limits.save(ACCOUNT, TIGHTER, LIMITS),
        limits.save(ACCOUNT, looser, LIMITS),
      ])
    ).toEqual([{ outcome: 'stored' }, { outcome: 'changed', stored: TIGHTER }]);
    expect(await limits.readFor(ACCOUNT)).toEqual(TIGHTER);
    // Compared now, the person may save them.
    expect(await limits.save(ACCOUNT, looser, TIGHTER)).toEqual({ outcome: 'stored' });
  });

  it('agent mode off is stored whatever another window has stored, with the limits of that one', async () => {
    const { limits } = setUp(moved({ [ACCOUNT]: TIGHTER }));
    const answer = await limits.save(ACCOUNT, OFF, LIMITS);
    expect(answer).toEqual({ outcome: 'changed', stored: { ...TIGHTER, enabled: false } });
    expect(await limits.readFor(ACCOUNT)).toEqual({ ...TIGHTER, enabled: false });
  });

  it('agent mode off that another window has stored already is stored', async () => {
    const { limits } = setUp(moved({ [ACCOUNT]: OFF }));
    expect(await limits.save(ACCOUNT, OFF, LIMITS)).toEqual({ outcome: 'stored' });
  });

  it.each<[string, AccountLimits, AgentPolicy, string]>([
    ['old limits', LIMITS, TIGHTER, 'old-limits-apply'],
    ['old limits with agent mode off', OFF, LIMITS, 'agent-mode-stays-off'],
    ['no limits', 'none', LIMITS, 'agent-mode-stays-off'],
    ['no limits, agent mode off', 'none', OFF, 'agent-mode-stays-off'],
  ])('a write that fails, %s: the answer says what applies', async (_, before, after, outcome) => {
    const { local, limits } = setUp(moved(typeof before === 'object' ? { [ACCOUNT]: before } : {}));
    local.set.mockImplementation(full);
    expect(await limits.save(ACCOUNT, after, before)).toEqual({ outcome });
    expect(await limits.readFor(ACCOUNT)).toEqual(before);
  });

  it('what is read back differs: the answer says what applies', async () => {
    const { local, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    local.set.mockImplementationOnce(() => Promise.resolve());
    expect(await limits.save(ACCOUNT, TIGHTER, LIMITS)).toEqual({ outcome: 'old-limits-apply' });
  });

  it.each<[string, AgentPolicy, AgentPolicy]>([
    ['looser limits', LIMITS, { ...LIMITS, maxSpendPerActionSats: 400_000 }],
    ['agent mode off with another floor price', OFF, { ...OFF, floorPriceSatsPerCat: 1 }],
  ])('%s, stored, and the read right after fails: they are stored', async (_, before, after) => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: before }));
    const set = local.set.getMockImplementation();
    local.set.mockImplementation(items => {
      if (AGENT_LIMITS_KEY in items) local.get.mockRejectedValueOnce(new Error('no answer'));
      return set?.(items) ?? Promise.resolve();
    });
    expect(await limits.save(ACCOUNT, after, before)).toEqual({ outcome: 'stored' });
    expect(await worker().readFor(ACCOUNT)).toEqual(after);
  });

  it('limits of another window, and one read fails: the answer carries them', async () => {
    const { local, limits } = setUp(moved({ [ACCOUNT]: TIGHTER }));
    local.get.mockRejectedValueOnce(new Error('no answer'));
    expect(await limits.save(ACCOUNT, { ...LIMITS, dailyCapSats: 900_000 }, LIMITS)).toEqual({
      outcome: 'changed',
      stored: TIGHTER,
    });
  });

  it('storage without an answer: the save ends, and the next one has its turn', async () => {
    const { local, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    vi.useFakeTimers();
    local.set.mockImplementationOnce(noAnswer);
    const first = limits.save(ACCOUNT, TIGHTER, LIMITS);
    const second = limits.save(ACCOUNT, TIGHTER, LIMITS);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first).toEqual({ outcome: 'old-limits-apply' });
    expect(await second).toEqual({ outcome: 'stored' });
  });

  it.each([
    ['tighter limits', TIGHTER, 'limits-not-checked'],
    ['agent mode off', OFF, 'agent-mode-not-checked'],
  ])('%s, nothing can be read: the answer says that nobody knows', async (_, after, outcome) => {
    const { local, session, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    session.set.mockImplementation(full);
    local.get.mockImplementation(full);
    expect(await limits.save(ACCOUNT, after, LIMITS)).toEqual({ outcome });
  });
});

describe('agent mode off that cannot be stored', () => {
  it('holds for a new service worker too, and until limits are stored', async () => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS, [OTHER]: LIMITS }));
    const stores = local.set.getMockImplementation();
    local.set.mockImplementation(full);
    expect(await limits.save(ACCOUNT, OFF, LIMITS)).toEqual({ outcome: 'agent-mode-off-for-now' });
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
    expect(await worker().readFor(OTHER)).toEqual(LIMITS);

    // A second try with the same storage says the same.
    expect(await limits.save(ACCOUNT, OFF, OFF)).toEqual({ outcome: 'agent-mode-off-for-now' });

    if (stores) local.set.mockImplementation(stores);
    expect(await limits.save(ACCOUNT, OFF, OFF)).toEqual({ outcome: 'stored' });
    expect(await limits.save(ACCOUNT, LIMITS, OFF)).toEqual({ outcome: 'stored' });
    expect(await worker().readFor(ACCOUNT)).toEqual(LIMITS);
  });

  it('holds although the limits cannot be read', async () => {
    const { local, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    local.get.mockImplementation(full);
    expect(await limits.save(ACCOUNT, OFF, LIMITS)).toEqual({ outcome: 'agent-mode-off-for-now' });
  });

  it('nor held: off in this service worker, and stored once storage takes it', async () => {
    const { local, session, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS }));
    const stores = local.set.getMockImplementation();
    local.set.mockImplementation(full);
    session.set.mockImplementation(full);
    expect(await limits.save(ACCOUNT, OFF, LIMITS)).toEqual({
      outcome: 'agent-mode-off-may-not-last',
    });
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);

    if (stores) local.set.mockImplementation(stores);
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
    await vi.waitFor(() => expect(local.store.get(agentModeOffKey(ACCOUNT))).toBe(true));
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
  });

  it('is held once the browser takes that, by a read while it still cannot be stored', async () => {
    const { local, session, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS }));
    local.set.mockImplementation(full);
    session.set.mockImplementationOnce(full);
    expect(await limits.save(ACCOUNT, OFF, LIMITS)).toEqual({
      outcome: 'agent-mode-off-may-not-last',
    });
    expect(session.store.has(AGENT_MODE_OFF_KEY)).toBe(false);
    await limits.readFor(ACCOUNT);
    await vi.waitFor(() => expect(session.store.get(AGENT_MODE_OFF_KEY)).toEqual([ACCOUNT]));
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
  });

  it('the answer follows what storage takes: nothing, only the hold, off itself', async () => {
    const { local, session, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    const stores = local.set.getMockImplementation();
    const holds = session.set.getMockImplementation();
    if (!stores || !holds) throw new Error('no storage');
    local.set.mockImplementation(full);
    session.set.mockImplementation(full);
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'agent-mode-off-may-not-last' });
    session.set.mockImplementation(holds);
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'agent-mode-off-for-now' });
    local.set.mockImplementation(stores);
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'stored' });
  });

  it('is stored by the next service worker, and only then the hold ends', async () => {
    const { local, session, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS, [OTHER]: LIMITS }));
    const stores = local.set.getMockImplementation();
    local.set.mockImplementation(full);
    await limits.turnOff(ACCOUNT);
    await limits.turnOff(OTHER);
    const next = worker();
    const tries = local.set.mock.calls.length;
    expect(await next.readFor(ACCOUNT)).toEqual(OFF);
    await vi.waitFor(() => expect(local.set.mock.calls.length).toBeGreaterThan(tries + 1));
    expect(session.store.get(AGENT_MODE_OFF_KEY)).toEqual([ACCOUNT, OTHER]);

    if (stores) local.set.mockImplementation(stores);
    expect(await next.readFor(ACCOUNT)).toEqual(OFF);
    await vi.waitFor(() => expect(session.store.get(AGENT_MODE_OFF_KEY)).toEqual([]));
    expect(local.store.get(agentModeOffKey(ACCOUNT))).toBe(true);
    expect(local.store.get(agentModeOffKey(OTHER))).toBe(true);
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
    // Turned on again by the person.
    expect(await next.save(ACCOUNT, LIMITS, OFF)).toEqual({ outcome: 'stored' });
    expect(await worker().readFor(ACCOUNT)).toEqual(LIMITS);
    expect(await worker().readFor(OTHER)).toEqual(OFF);
  });

  it('beside limits that cannot be read: held, and not said to be stored', async () => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: DAMAGED }));
    local.set.mockImplementation(full);
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'agent-mode-off-for-now' });
    expect(await worker().readFor(ACCOUNT)).toBe('unreadable');
  });

  it('a hold the browser has lost ends too when limits are saved', async () => {
    const { local, session, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    const stores = local.set.getMockImplementation();
    local.set.mockImplementation(full);
    await limits.turnOff(ACCOUNT);
    session.store.clear();
    if (stores) local.set.mockImplementation(stores);
    expect(await limits.save(ACCOUNT, TIGHTER, OFF)).toEqual({ outcome: 'stored' });
    expect(await limits.readFor(ACCOUNT)).toEqual(TIGHTER);
  });

  it('once stored, a read writes nothing', async () => {
    const { local, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'stored' });
    const { length } = local.set.mock.calls;
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
    // Closing the request has its turn after everything a read has asked for.
    await limits.checked(ACCOUNT);
    expect(local.set).toHaveBeenCalledTimes(length + 1);
  });

  it('is stored although it cannot be held', async () => {
    const { session, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    session.set.mockImplementation(full);
    expect(await limits.save(ACCOUNT, OFF, LIMITS)).toEqual({ outcome: 'stored' });
  });

  it('an entry of another shape holds every account off', async () => {
    const { session, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    session.store.set(AGENT_MODE_OFF_KEY, 'damaged');
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
  });

  it('nothing is read while the browser does not say what is held', async () => {
    const { session, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    session.get.mockImplementation(full);
    await expect(limits.readFor(ACCOUNT)).rejects.toThrow('full');
  });
});

it('a person who closes the request to check the limits is not asked again; the limits stay', async () => {
  const { limits, worker } = setUp(root({ [ACCOUNT]: LIMITS, [OTHER]: LIMITS }));
  await limits.checked(ACCOUNT);
  expect(await worker().read()).toEqual({
    accounts: { [ACCOUNT]: OFF, [OTHER]: OFF },
    others: 'none',
    toCheck: [OTHER],
  });
});

describe('turning agent mode off without the limits', () => {
  const OFF_BESIDE = agentModeOffKey(ACCOUNT);

  it('writes at once, reads nothing first, and leaves the limits as they are', async () => {
    const { local, session, limits } = setUp(moved({ [ACCOUNT]: LIMITS, [OTHER]: LIMITS }));
    const done = limits.turnOff(ACCOUNT);
    expect(local.set).toHaveBeenCalledWith({ [OFF_BESIDE]: true });
    expect(local.get).not.toHaveBeenCalled();
    expect(session.get).not.toHaveBeenCalled();
    expect(await done).toEqual({ outcome: 'stored' });
    expect(local.store.get(AGENT_LIMITS_KEY)).toMatchObject({
      accounts: { [ACCOUNT]: LIMITS, [OTHER]: LIMITS },
    });
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
    expect(await limits.readFor(OTHER)).toEqual(LIMITS);
  });

  it.each([
    ['a damaged entry', { accounts: { [ACCOUNT]: DAMAGED }, toCheck: [], of: 'first' }],
    ['limits of another shape', 'damaged'],
  ])('%s stays as it is, off stands beside it', async (_, damaged) => {
    const { local, limits, worker } = setUp({ ...moved({}), [AGENT_LIMITS_KEY]: damaged });
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'stored' });
    expect(local.store.get(AGENT_LIMITS_KEY)).toEqual(damaged);
    expect(local.store.get(OFF_BESIDE)).toBe(true);
    expect(await worker().readFor(ACCOUNT)).toBe('unreadable');
    // Could they be read again, agent mode is off.
    local.store.set(AGENT_LIMITS_KEY, {
      accounts: { [ACCOUNT]: LIMITS },
      toCheck: [],
      of: 'first',
    });
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
  });

  it('a value of another shape beside the limits is off', async () => {
    const { limits } = setUp({ ...moved({ [ACCOUNT]: LIMITS }), [OFF_BESIDE]: 'no' });
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
  });

  it('while the entry for off cannot be read, no limits are answered', async () => {
    const { local, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    const get = local.get.getMockImplementation();
    local.get.mockImplementation(keys =>
      [keys].flat().includes(OFF_BESIDE)
        ? Promise.reject(new Error('no answer'))
        : (get?.(keys) ?? Promise.resolve({}))
    );
    await expect(limits.readFor(ACCOUNT)).rejects.toThrow('no answer');
  });

  it('a turning on that breaks off between its two writes leaves it off', async () => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS }));
    await limits.turnOff(ACCOUNT);
    const set = local.set.getMockImplementation();
    let isBrokenOff = false;
    local.set.mockImplementation(items => {
      if (!(OFF_BESIDE in items)) return set?.(items) ?? Promise.resolve();
      // The service worker ends here: its last write never reaches storage.
      isBrokenOff = true;
      return new Promise(() => undefined);
    });
    void limits.save(ACCOUNT, TIGHTER, OFF);
    await vi.waitFor(() => expect(isBrokenOff).toBe(true));
    expect(local.store.get(AGENT_LIMITS_KEY)).toMatchObject({ accounts: { [ACCOUNT]: TIGHTER } });
    expect(await worker().readFor(ACCOUNT)).toEqual({ ...TIGHTER, enabled: false });
  });

  it('a write that fails: off is held while the browser is open, and that is said', async () => {
    const { local, session, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS }));
    local.set.mockRejectedValue(new Error('full'));
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'agent-mode-off-for-now' });
    expect(session.store.get(AGENT_MODE_OFF_KEY)).toEqual([ACCOUNT]);
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
  });

  it('a write that changes nothing is not said to be stored', async () => {
    const { local, session, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    local.set.mockResolvedValue(undefined);
    session.set.mockRejectedValue(new Error('full'));
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'agent-mode-off-may-not-last' });
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
  });

  it('a save asked for before it, which ends later, does not bring agent mode on', async () => {
    const { local, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    let store: (() => void) | undefined;
    local.set.mockImplementationOnce(
      items =>
        new Promise(resolve => {
          store = () => {
            for (const [key, value] of Object.entries(items)) local.store.set(key, value);
            resolve();
          };
        })
    );
    const saving = limits.save(ACCOUNT, TIGHTER, LIMITS);
    await vi.waitFor(() => expect(store).toBeDefined());
    const turningOff = limits.turnOff(ACCOUNT);
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
    store?.();
    const tighterOff = { ...TIGHTER, enabled: false };
    expect(await saving).toEqual({ outcome: 'changed', stored: tighterOff });
    expect(await turningOff).toEqual({ outcome: 'stored' });
    expect(await limits.readFor(ACCOUNT)).toEqual(tighterOff);
  });

  it('a turning on that is under way does not end it, not for a moment', async () => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS }));
    await limits.turnOff(ACCOUNT);
    const turningOn = limits.save(ACCOUNT, LIMITS, OFF);
    const turningOff = limits.turnOff(ACCOUNT);
    expect(await turningOn).toEqual({ outcome: 'changed', stored: OFF });
    expect(await turningOff).toEqual({ outcome: 'stored' });
    const writes = local.set.mock.calls.map(([items]) => items);
    expect(writes.filter(items => OFF_BESIDE in items)).toEqual(
      Array.from({ length: writes.length - 1 }, () => ({ [OFF_BESIDE]: true }))
    );
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
  });

  it('off counts from the first moment, before storage has answered', async () => {
    const { local, limits } = setUp(moved({ [ACCOUNT]: LIMITS, [OTHER]: LIMITS }));
    let refuse: ((error: Error) => void) | undefined;
    local.set.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    const turningOff = limits.turnOff(ACCOUNT);
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
    expect(await limits.readFor(OTHER)).toEqual(LIMITS);
    refuse?.(new Error('full'));
    expect(await turningOff).toEqual({ outcome: 'stored' });
  });

  it('the end of off is written but not there afterwards: not said to be stored', async () => {
    const { local, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    await limits.turnOff(ACCOUNT);
    const set = local.set.getMockImplementation();
    local.set.mockImplementation(items =>
      OFF_BESIDE in items ? Promise.resolve() : (set?.(items) ?? Promise.resolve())
    );
    expect(await limits.save(ACCOUNT, TIGHTER, OFF)).toEqual({
      outcome: 'saved-agent-mode-stays-off',
    });
    expect(await limits.readFor(ACCOUNT)).toEqual({ ...TIGHTER, enabled: false });
  });

  it.each([
    ['the limits', 0],
    ['the end of off', 1],
  ])('turned on again without reading back %s: it stays off', async (_, writesBefore) => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS }));
    await limits.turnOff(ACCOUNT);
    const get = local.get.getMockImplementation();
    const set = local.set.getMockImplementation();
    let writes = 0;
    local.set.mockImplementation(items => {
      writes += 1;
      if (writes > writesBefore) {
        local.get.mockRejectedValue(new Error('no answer'));
        // The last write is answered as done, and storage has not taken it.
        if (writesBefore > 0) return Promise.resolve();
      }
      return set?.(items) ?? Promise.resolve();
    });
    expect(await limits.save(ACCOUNT, LIMITS, OFF)).toEqual({ outcome: 'limits-not-checked' });
    local.get.mockImplementation(keys => get?.(keys) ?? Promise.resolve({}));
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
  });

  /** A click on off that could be neither stored nor read back; storage answers again since. */
  async function clickedOffUnchecked() {
    const { local, session, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS }));
    const get = local.get.getMockImplementation();
    const set = local.set.getMockImplementation();
    if (!get || !set) throw new Error('no storage');
    local.set.mockImplementation(full);
    local.get.mockImplementation(() => Promise.reject(new Error('no answer')));
    session.get.mockImplementationOnce(() => Promise.reject(new Error('no answer')));
    expect(await limits.turnOff(ACCOUNT)).toEqual({ outcome: 'agent-mode-not-checked' });
    await expect(limits.readFor(ACCOUNT)).rejects.toThrow('no answer');
    local.get.mockImplementation(get);
    local.set.mockImplementation(set);
    return { local, limits, worker };
  }

  it('nothing can be read after the click: off all the same, and stored once it can', async () => {
    const { local, limits, worker } = await clickedOffUnchecked();
    expect(await limits.readFor(ACCOUNT)).toEqual(OFF);
    await vi.waitFor(() => expect(local.store.get(OFF_BESIDE)).toBe(true));
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
    expect(await limits.save(ACCOUNT, TIGHTER, OFF)).toEqual({ outcome: 'stored' });
    expect(await worker().readFor(ACCOUNT)).toEqual(TIGHTER);
  });

  it('such an off that a save ends is not stored again by a read beside it', async () => {
    const { limits, worker } = await clickedOffUnchecked();
    const [saved, read] = await Promise.all([
      limits.save(ACCOUNT, TIGHTER, OFF),
      limits.readFor(ACCOUNT),
    ]);
    expect(saved).toEqual({ outcome: 'stored' });
    expect(read).toEqual(OFF);
    // Closing the request has its turn after everything that was waiting.
    await limits.checked(ACCOUNT);
    expect(await worker().readFor(ACCOUNT)).toEqual(TIGHTER);
  });

  it('the end of off is stored, and the read right after fails: off is stored once more', async () => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS }));
    await limits.turnOff(ACCOUNT);
    const set = local.set.getMockImplementation();
    local.set.mockImplementation(items => {
      if (items[OFF_BESIDE] === false) local.get.mockRejectedValueOnce(new Error('no answer'));
      return set?.(items) ?? Promise.resolve();
    });
    expect(await limits.save(ACCOUNT, TIGHTER, OFF)).toEqual({
      outcome: 'saved-agent-mode-stays-off',
    });
    expect(local.store.get(OFF_BESIDE)).toBe(true);
    expect(await worker().readFor(ACCOUNT)).toEqual({ ...TIGHTER, enabled: false });
  });

  it('new limits saved beside a damaged entry replace it and end off', async () => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: DAMAGED }));
    await limits.turnOff(ACCOUNT);
    expect(await limits.save(ACCOUNT, LIMITS, 'unreadable')).toEqual({ outcome: 'stored' });
    expect(local.store.get(OFF_BESIDE)).toBe(false);
    expect(await worker().readFor(ACCOUNT)).toEqual(LIMITS);
  });

  it('limits saved by the person end it; a save that fails does not', async () => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS }));
    await limits.turnOff(ACCOUNT);
    local.set.mockRejectedValueOnce(new Error('full'));
    expect(await limits.save(ACCOUNT, LIMITS, OFF)).toEqual({
      outcome: 'saved-agent-mode-stays-off',
    });
    expect(await worker().readFor(ACCOUNT)).toEqual(OFF);
    // A form opened while agent mode was on.
    expect(await limits.save(ACCOUNT, TIGHTER, LIMITS)).toEqual({
      outcome: 'changed',
      stored: OFF,
    });
    expect(await limits.save(ACCOUNT, LIMITS, OFF)).toEqual({ outcome: 'stored' });
    expect(await worker().readFor(ACCOUNT)).toEqual(LIMITS);
  });
});

describe('agent mode turned on while it is held off', () => {
  const OFF_BESIDE = agentModeOffKey(ACCOUNT);

  /** The next write of the held accounts fails: the hold does not end with the save. */
  function heldOff() {
    const areas = setUp(moved({ [ACCOUNT]: LIMITS }));
    areas.session.store.set(AGENT_MODE_OFF_KEY, [ACCOUNT]);
    areas.session.set.mockRejectedValueOnce(new Error('full'));
    return areas;
  }

  it('the hold does not end: the limits are saved, and off is stored beside them', async () => {
    const { local, session, limits, worker } = heldOff();
    expect(await limits.save(ACCOUNT, TIGHTER, OFF)).toEqual({
      outcome: 'saved-agent-mode-stays-off',
    });
    expect(local.store.get(OFF_BESIDE)).toBe(true);
    // The browser is closed right after the answer.
    session.store.clear();
    expect(await worker().readFor(ACCOUNT)).toEqual({ ...TIGHTER, enabled: false });
    expect(await worker().save(ACCOUNT, TIGHTER, { ...TIGHTER, enabled: false })).toEqual({
      outcome: 'stored',
    });
    expect(await worker().readFor(ACCOUNT)).toEqual(TIGHTER);
  });

  it('nor can off be stored: the answer says that it is off for now', async () => {
    const { local, limits, worker } = heldOff();
    const set = local.set.getMockImplementation();
    local.set.mockImplementation(items =>
      OFF_BESIDE in items ? full() : (set?.(items) ?? Promise.resolve())
    );
    expect(await limits.save(ACCOUNT, TIGHTER, OFF)).toEqual({
      outcome: 'saved-agent-mode-off-for-now',
    });
    expect(await worker().readFor(ACCOUNT)).toEqual({ ...TIGHTER, enabled: false });
  });
});

describe('a wallet removed while its limits are written', () => {
  /** The next write of the limits comes after the removal. */
  function removedBeforeTheWrite(local: ReturnType<typeof area>) {
    local.set.mockImplementationOnce(items => {
      for (const [name, value] of Object.entries(noAgentLimits())) local.store.set(name, value);
      for (const [name, value] of Object.entries(items)) local.store.set(name, value);
      return Promise.resolve();
    });
  }

  it('a save leaves no limits behind and is not said to be stored', async () => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: LIMITS, [OTHER]: LIMITS }));
    removedBeforeTheWrite(local);
    expect(await limits.save(ACCOUNT, TIGHTER, LIMITS)).toEqual({
      outcome: 'agent-mode-stays-off',
    });
    expect(await worker().read()).toEqual({ accounts: {}, others: 'none', toCheck: [] });
    // The same Secret Key restored: its first limits are saved as any others.
    expect(await limits.save(ACCOUNT, TIGHTER, 'none')).toEqual({ outcome: 'stored' });
    expect(await limits.readFor(ACCOUNT)).toEqual(TIGHTER);
  });

  it('nothing of an account that was held off is stored for the next wallet', async () => {
    const { local, session, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    session.store.set(AGENT_MODE_OFF_KEY, [ACCOUNT]);
    removedBeforeTheWrite(local);
    expect(await limits.save(ACCOUNT, TIGHTER, OFF)).toEqual({ outcome: 'agent-mode-stays-off' });
    expect(local.store.has(agentModeOffKey(ACCOUNT))).toBe(false);
    expect(session.set).not.toHaveBeenCalled();
  });

  it.each([
    ['held off', false],
    ['turned off before', true],
  ])('nor when the write is refused as well, %s', async (_, isTurnedOff) => {
    const { local, session, limits } = setUp(moved({ [ACCOUNT]: LIMITS }));
    if (isTurnedOff) await limits.turnOff(ACCOUNT);
    else session.store.set(AGENT_MODE_OFF_KEY, [ACCOUNT]);
    local.set.mockImplementationOnce(() => {
      local.store.delete(agentModeOffKey(ACCOUNT));
      for (const [name, value] of Object.entries(noAgentLimits())) local.store.set(name, value);
      return full();
    });
    expect(await limits.save(ACCOUNT, TIGHTER, OFF)).toEqual({ outcome: 'agent-mode-stays-off' });
    expect(local.store.has(agentModeOffKey(ACCOUNT))).toBe(false);
    expect(session.set).not.toHaveBeenCalled();
  });

  it('closing the request to check them leaves none behind either', async () => {
    const { local, limits, worker } = setUp(moved({ [ACCOUNT]: OFF, [OTHER]: OFF }, [ACCOUNT]));
    removedBeforeTheWrite(local);
    await expect(limits.checked(ACCOUNT)).rejects.toThrow('the wallet was removed meanwhile');
    expect(await worker().read()).toEqual({ accounts: {}, others: 'none', toCheck: [] });
  });
});

describe('saving and booking share one order', () => {
  const NOW = new Date('2026-12-24T12:00:00Z');
  function withLedger() {
    const { local } = setUp(moved({ [ACCOUNT]: LIMITS }));
    const oneAtATime = createOneAtATime();
    const limits = createAgentLimits({
      local,
      session: area(),
      oneAtATime,
      accountsWithSpend: () => Promise.resolve([]),
    });
    const ledger = createSpendLedger({ local, now: () => NOW, oneAtATime });
    /** Books `sats` when the limits of that moment allow it. */
    function book(sats: number, meanwhile: () => Promise<void> = () => Promise.resolve()) {
      return ledger.bookIfAllowed(ACCOUNT, sats, async (_spent, amount) => {
        const now = await limits.readFor(ACCOUNT);
        await meanwhile();
        return typeof now === 'object' && now.enabled && amount <= now.maxSpendPerActionSats;
      });
    }
    return { limits, book };
  }

  it('limits saved while a spend is booked count from the next one on', async () => {
    const { limits, book } = withLedger();
    let finish: (() => void) | undefined;
    const booking = book(1_000, () => new Promise<void>(resolve => void (finish = resolve)));
    const saving = limits.save(ACCOUNT, TIGHTER, LIMITS);
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(await limits.readFor(ACCOUNT)).toEqual(LIMITS);
    finish?.();
    expect(await booking).toBe(1_000);
    expect(await saving).toEqual({ outcome: 'stored' });
    await expect(book(1_000)).rejects.toEqual(new SpendLedgerError('over-limit'));
  });

  it('a spend asked for after a save meets the new limits', async () => {
    const { limits, book } = withLedger();
    const saving = limits.save(ACCOUNT, OFF, LIMITS);
    const booking = book(1);
    expect(await saving).toEqual({ outcome: 'stored' });
    await expect(booking).rejects.toEqual(new SpendLedgerError('over-limit'));
  });
});
