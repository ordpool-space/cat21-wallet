import type { AgentPolicy } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import {
  type AccountLimits,
  type AgentLimits,
  asAccountLimits,
  asAgentLimits,
  isAgentModeOn,
  isSameLimits,
  limitsOf,
} from './agent-limits';
import { AGENT_OPERATION_KINDS } from './stored-agent-policy';

function policy(overrides: Partial<AgentPolicy> = {}): AgentPolicy {
  return {
    enabled: true,
    maxSpendPerActionSats: 10_000,
    dailyCapSats: 100_000,
    maxFeeRateSatPerVbyte: 50,
    floorPriceSatsPerCat: 21_000,
    allowedCounterparties: [],
    allowedOperations: [...AGENT_OPERATION_KINDS],
    ...overrides,
  };
}

/** What a page reads of an answer that holds `accounts`. */
function sent(accounts: Record<string, unknown>, others: AgentLimits['others'] = 'none') {
  const limits = asAgentLimits({ accounts, others, toCheck: [] });
  if (!limits) throw new Error('no limits');
  return limits;
}

describe('limitsOf', () => {
  it('returns the stored policy when one exists', () => {
    const limits = sent({ 'acct-a': policy({ dailyCapSats: 42 }) });
    expect(limitsOf(limits, 'acct-a')).toEqual(policy({ dailyCapSats: 42 }));
  });

  it('returns none for an account with no policy, whatever another account has', () => {
    const limits = sent({ 'acct-b': policy() });
    expect(limitsOf(limits, 'acct-a')).toBe('none');
    expect(limitsOf(limits, 'constructor')).toBe('none');
  });

  it('an entry that cannot be read stays one', () => {
    expect(limitsOf(sent({ 'acct-a': { enabled: true } }), 'acct-a')).toBe('unreadable');
  });

  it('an account without an entry is not known when others cannot be read', () => {
    const limits = sent({ 'acct-b': policy() }, 'unreadable');
    expect(limitsOf(limits, 'acct-a')).toBe('unreadable');
    expect(limitsOf(limits, 'acct-b')).toEqual(policy());
  });
});

describe('isAgentModeOn', () => {
  it.each<[string, AccountLimits, boolean]>([
    ['true when policy exists and enabled === true', policy({ enabled: true }), true],
    ['false when policy exists but enabled === false', policy({ enabled: false }), false],
    ['false for an account with no policy', 'none', false],
    ['false for limits that cannot be read', 'unreadable', false],
    ['false without an allowed action', policy({ allowedOperations: [] }), false],
  ])('%s', (_, limits, isOn) => {
    expect(isAgentModeOn(limits)).toBe(isOn);
  });
});

describe('isSameLimits', () => {
  it.each<[string, AccountLimits, AccountLimits, boolean]>([
    ['the same values', policy(), policy(), true],
    [
      'actions in another order',
      policy({ allowedOperations: ['cat21_place_bid', 'cat21_mint'] }),
      policy({ allowedOperations: ['cat21_mint', 'cat21_place_bid'] }),
      true,
    ],
    ['another cap', policy(), policy({ dailyCapSats: 1 }), false],
    ['agent mode off', policy(), policy({ enabled: false }), false],
    ['none and none', 'none', 'none', true],
    ['none and unreadable', 'none', 'unreadable', false],
    ['none and limits', 'none', policy(), false],
  ])('%s', (_, a, b, isSame) => {
    expect(isSameLimits(a, b)).toBe(isSame);
    expect(isSameLimits(b, a)).toBe(isSame);
  });
});

it.each([
  ['no record', null],
  ['a refusal', { refused: 'limits-failed' }],
  ['no accounts', { others: 'none', toCheck: [] }],
  ['no word on the others', { accounts: {}, toCheck: [] }],
  ['a list to check of another shape', { accounts: {}, others: 'none', toCheck: [1] }],
])('an answer that is %s is no limits', (_, answer) => {
  expect(asAgentLimits(answer)).toBeNull();
});

it('limits of another shape are null, never none', () => {
  expect(asAccountLimits({ enabled: true })).toBeNull();
  expect(asAccountLimits(undefined)).toBeNull();
  expect(asAccountLimits('none')).toBe('none');
  expect(asAccountLimits('unreadable')).toBe('unreadable');
  expect(asAccountLimits(policy())).toEqual(policy());
});
