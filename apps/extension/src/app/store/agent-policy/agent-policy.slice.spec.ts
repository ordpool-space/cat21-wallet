import type { AgentPolicy } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';

import {
  agentPolicySlice,
  clearPolicyForAccount,
  setPolicyForAccount,
  takeOverStoredPolicy,
} from './agent-policy.slice';

const reducer = agentPolicySlice.reducer;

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

describe('agentPolicySlice', () => {
  describe('takeOverStoredPolicy', () => {
    const before = {
      policies: { 'acct-a': policy(), 'acct-b': policy() },
      spentToday: { 'acct-a': { sats: 7, dayKey: '2026-12-24' } },
    };

    it.each([
      ['limits', policy({ dailyCapSats: 5 })],
      ['an entry that cannot be read', { enabled: true }],
    ])("puts %s in the place of one account's policy, just as they are", (_, entry) => {
      const next = reducer(before, takeOverStoredPolicy({ accountId: 'acct-a', entry }));
      expect(next).toEqual({ ...before, policies: { ...before.policies, 'acct-a': entry } });
    });

    it('no entry leaves the account without a policy; its total stays', () => {
      const next = reducer(before, takeOverStoredPolicy({ accountId: 'acct-a', entry: undefined }));
      expect(next).toEqual({ ...before, policies: { 'acct-b': policy() } });
    });

    it('an account without a policy gets none', () => {
      const taken = takeOverStoredPolicy({ accountId: 'acct-c', entry: policy() });
      expect(reducer(before, taken)).toEqual(before);
    });
  });

  describe('setPolicyForAccount', () => {
    it('stores the policy keyed by accountId', () => {
      const next = reducer(
        undefined,
        setPolicyForAccount({ accountId: 'acct-a', policy: policy() })
      );
      expect(next.policies['acct-a']?.enabled).toBe(true);
      expect(next.policies['acct-a']?.dailyCapSats).toBe(100_000);
    });

    it('keeps policies of other accounts intact', () => {
      const after1 = reducer(
        undefined,
        setPolicyForAccount({ accountId: 'acct-a', policy: policy({ dailyCapSats: 100_000 }) })
      );
      const after2 = reducer(
        after1,
        setPolicyForAccount({ accountId: 'acct-b', policy: policy({ dailyCapSats: 50_000 }) })
      );
      expect(after2.policies['acct-a']?.dailyCapSats).toBe(100_000);
      expect(after2.policies['acct-b']?.dailyCapSats).toBe(50_000);
    });

    it('replaces an existing policy for the same account', () => {
      const after1 = reducer(
        undefined,
        setPolicyForAccount({ accountId: 'acct-a', policy: policy({ dailyCapSats: 100_000 }) })
      );
      const after2 = reducer(
        after1,
        setPolicyForAccount({ accountId: 'acct-a', policy: policy({ dailyCapSats: 21_000 }) })
      );
      expect(after2.policies['acct-a']?.dailyCapSats).toBe(21_000);
    });
  });

  describe('clearPolicyForAccount', () => {
    it('removes the policy AND the spentToday entry for that account', () => {
      let state = reducer(
        undefined,
        setPolicyForAccount({ accountId: 'acct-a', policy: policy() })
      );
      // A stored total, as the ledger's one-time carry-over reads it.
      state = { ...state, spentToday: { 'acct-a': { sats: 5_000, dayKey: '2026-06-17' } } };
      state = reducer(state, clearPolicyForAccount({ accountId: 'acct-a' }));
      expect(state.policies['acct-a']).toBeUndefined();
      expect(state.spentToday['acct-a']).toBeUndefined();
    });

    it('does not touch other accounts when clearing one', () => {
      let state = reducer(
        undefined,
        setPolicyForAccount({ accountId: 'acct-a', policy: policy() })
      );
      state = reducer(
        state,
        setPolicyForAccount({ accountId: 'acct-b', policy: policy({ dailyCapSats: 7 }) })
      );
      state = reducer(state, clearPolicyForAccount({ accountId: 'acct-a' }));
      expect(state.policies['acct-a']).toBeUndefined();
      expect(state.policies['acct-b']?.dailyCapSats).toBe(7);
    });
  });
});
