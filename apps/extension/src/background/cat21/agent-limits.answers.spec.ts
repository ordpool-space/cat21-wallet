import type { AgentPolicy } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import {
  type AccountLimits,
  type SavedLimits,
  isAgentModeOn,
  isSameLimits,
} from '@shared/cat21/agent-limits';
import {
  AGENT_LIMITS_KEY,
  AGENT_LIMITS_MOVED_KEY,
  AGENT_MODE_OFF_KEY,
  agentModeOffKey,
} from '@shared/storage/agent-limits-keys';

import { createAgentLimits } from './agent-limits';
import { createOneAtATime } from './one-at-a-time';

/**
 * The answer to a change of the limits says what is stored, or that nobody could check
 * it: every change, from every state, with storage failing at every one of its calls. The
 * service worker that answers and the next one have to read what the answer said, and so
 * does the one after a restart of the browser, unless the answer says "for now".
 */
const ACCOUNT = 'e87a850b:0';
const LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
const OFF = { ...LIMITS, enabled: false };

type Items = Record<string, unknown>;
/** A read never answers `lands` or `lost`: it fails then. */
type Fault = 'fails' | 'lands, then fails' | 'is lost';
const FAULTS: Fault[] = ['fails', 'lands, then fails', 'is lost'];

/** Both storage areas, whose calls are counted together; `faultAt` names those that fail. */
function browser(local: Items, session: Items) {
  const calls: { count: number; faultAt(call: number): Fault | null } = {
    count: 0,
    faultAt: () => null,
  };
  function area(initial: Items) {
    const store = new Map(Object.entries(initial));
    return {
      items: () => structuredClone(Object.fromEntries(store)),
      async get(keys: string | string[]) {
        await Promise.resolve();
        if (calls.faultAt(calls.count++)) throw new Error('no answer');
        return Object.fromEntries(
          [keys]
            .flat()
            .filter(key => store.has(key))
            .map(key => [key, structuredClone(store.get(key))])
        );
      },
      async set(items: Items) {
        await Promise.resolve();
        const fault = calls.faultAt(calls.count++);
        if (fault === null || fault === 'lands, then fails') {
          for (const [key, value] of Object.entries(items)) store.set(key, structuredClone(value));
        }
        if (fault !== null && fault !== 'is lost') throw new Error('not saved');
      },
    };
  }
  const areas = { local: area(local), session: area(session) };
  function worker() {
    const oneAtATime = createOneAtATime();
    const limits = createAgentLimits({
      ...areas,
      oneAtATime,
      accountsWithSpend: () => Promise.resolve([]),
    });
    return { ...limits, isDone: () => oneAtATime(() => Promise.resolve()) };
  }
  /** What a service worker would find that starts now, and changes nothing here. */
  function forTheNext() {
    return browser(areas.local.items(), areas.session.items()).worker().readFor(ACCOUNT);
  }
  /** The same once the browser was closed: what it holds in memory is gone. */
  function afterARestart() {
    return browser(areas.local.items(), {}).worker().readFor(ACCOUNT);
  }
  return { calls, worker, forTheNext, afterARestart };
}

function moved(accounts: Items) {
  return {
    [AGENT_LIMITS_KEY]: { accounts, toCheck: [], of: 'first' },
    [AGENT_LIMITS_MOVED_KEY]: 'first',
  };
}

type Change = [string, AgentPolicy | 'turn off'];
interface Start {
  label: string;
  local: Items;
  session?: Items;
}

const starts: Start[] = [
  { label: 'agent mode on', local: moved({ [ACCOUNT]: LIMITS }) },
  { label: 'agent mode off', local: moved({ [ACCOUNT]: OFF }) },
  {
    label: 'agent mode turned off beside the limits',
    local: { ...moved({ [ACCOUNT]: LIMITS }), [agentModeOffKey(ACCOUNT)]: true },
  },
  {
    label: 'agent mode held off while the browser is open',
    local: moved({ [ACCOUNT]: LIMITS }),
    session: { [AGENT_MODE_OFF_KEY]: [ACCOUNT] },
  },
  { label: 'no limits', local: moved({}) },
  { label: 'limits that cannot be read', local: moved({ [ACCOUNT]: { enabled: true } }) },
];
const changes: Change[] = [
  ['looser limits', { ...LIMITS, maxSpendPerActionSats: 400_000 }],
  ['an address more', { ...LIMITS, allowedCounterparties: ['bc1qone'] }],
  ['another floor price', { ...LIMITS, floorPriceSatsPerCat: 1 }],
  ['the same limits', LIMITS],
  ['agent mode off', OFF],
  ['agent mode off with other limits', { ...OFF, dailyCapSats: 1 }],
  ['agent mode off by the button', 'turn off'],
];

function isOff(asked: Change[1]): boolean {
  return asked === 'turn off' || !asked.enabled;
}

/**
 * Whether `now`, read from storage, is what the answer said. An unchecked one says nothing
 * of the limits, but off counts from the click.
 */
function isAsSaid(
  answer: SavedLimits,
  now: AccountLimits,
  { before, asked }: { before: AccountLimits; asked: Change[1] }
): boolean {
  switch (answer.outcome) {
    case 'stored':
      return asked === 'turn off' ? !isAgentModeOn(now) : isSameLimits(now, asked);
    case 'changed':
      return isSameLimits(now, answer.stored);
    case 'old-limits-apply':
      return isSameLimits(now, before);
    case 'agent-mode-stays-off':
    case 'agent-mode-off-for-now':
    case 'agent-mode-off-may-not-last':
      return !isAgentModeOn(now);
    case 'saved-agent-mode-stays-off':
    case 'saved-agent-mode-off-for-now':
      return asked !== 'turn off' && isSameLimits(now, { ...asked, enabled: false });
    case 'limits-not-checked':
    case 'agent-mode-not-checked':
      return !isOff(asked) || !isAgentModeOn(now);
    default: {
      const exhaustive: never = answer;
      return exhaustive;
    }
  }
}

/** Makes the change with `length` calls failing from call `first` on. */
async function change(
  { local, session = {} }: Start,
  asked: Change[1],
  fault: { kind: Fault; first: number; length: number }
) {
  const { calls, worker, forTheNext, afterARestart } = browser(local, session);
  // Read elsewhere: a read may write, and the change is to meet the state as it is.
  const before = await browser(local, session).worker().readFor(ACCOUNT);
  const limits = worker();
  calls.faultAt = call =>
    call >= fault.first && call < fault.first + fault.length ? fault.kind : null;
  const answer = await (asked === 'turn off'
    ? limits.turnOff(ACCOUNT)
    : limits.save(ACCOUNT, asked, before));
  const isFaultMet = calls.count > fault.first;
  calls.faultAt = () => null;
  const atOnce = await forTheNext();
  const restarted = await afterARestart();
  const here = await limits.readFor(ACCOUNT);
  await limits.isDone();
  const next = await worker().readFor(ACCOUNT);
  return { answer, before, here, next, isFaultMet, atOnce, restarted };
}

const cases = starts.flatMap(start =>
  changes.map(([label, asked]) => ({ start, asked, name: `${start.label}, saved: ${label}` }))
);

describe('an answer says what is stored, wherever storage fails', () => {
  it.each(cases)('$name', async ({ start, asked }) => {
    const wrong: unknown[] = [];
    let met = 0;
    for (const kind of FAULTS) {
      for (const length of [1, 2, 3, 100]) {
        for (let first = 0, isFaultMet = true; isFaultMet; first += 1) {
          const end = await change(start, asked, { kind, first, length });
          ({ isFaultMet } = end);
          if (isFaultMet) met += 1;
          const said = { before: end.before, asked };
          const found = [end.here, end.next];
          // Off that neither storage area took is not there for the next one, and that is said.
          const mayBeLost = ['agent-mode-off-may-not-last', 'agent-mode-not-checked'];
          if (!mayBeLost.includes(end.answer.outcome)) found.push(end.atOnce);
          // Off that is only held ends with the browser, and "for now" says that.
          const endsWithTheBrowser = [
            ...mayBeLost,
            'agent-mode-off-for-now',
            'saved-agent-mode-off-for-now',
            // Nothing is said of what is stored.
            'limits-not-checked',
          ];
          if (!endsWithTheBrowser.includes(end.answer.outcome)) found.push(end.restarted);
          if (found.every(now => isAsSaid(end.answer, now, said))) continue;
          wrong.push({ kind, first, length, answer: end.answer, found });
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(met).toBeGreaterThan(FAULTS.length);
  });

  it('without a fault every one of them is stored', async () => {
    const none = { kind: 'fails', first: Infinity, length: 0 } as const;
    for (const { start, asked } of cases) {
      const { answer, before, next } = await change(start, asked, none);
      expect(answer).toEqual({ outcome: 'stored' });
      expect(isAsSaid(answer, next, { before, asked })).toBe(true);
    }
  });
});
