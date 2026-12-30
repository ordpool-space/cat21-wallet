import type { AgentPolicy } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import type { AccountLimits, AgentLimits } from '@shared/cat21/agent-limits';

import { createLimitsGate } from './limits-gate';

const ACCOUNT = 'e87a850b:0';
const OWN = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const BUYER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const CAT = `${'a'.repeat(64)}i0`;
const LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_create_ask', 'cat21_accept_bid'],
};
const ask = {
  mode: 'manual' as const,
  catId: CAT,
  priceSats: 21_000,
  paymentAddress: OWN,
  expectedCatIds: [CAT],
  expectedInscriptionIds: [],
};
const accept = {
  mode: 'manual' as const,
  bidPsbt: '00',
  expectedCatId: CAT,
  expectedPriceSats: 21_000,
  expectedSellerUtxo: { txid: 'a'.repeat(64), vout: 0 },
  expectedCatIds: [CAT],
  expectedInscriptionIds: [],
};

function gateOn(stored: AccountLimits | Error, shown: AccountLimits = LIMITS) {
  const answer: AgentLimits = {
    accounts: typeof stored === 'object' && 'enabled' in stored ? { [ACCOUNT]: stored } : {},
    others: stored === 'none' ? 'none' : 'unreadable',
    toCheck: [],
  };
  return createLimitsGate({
    accountId: ACCOUNT,
    shown: () => shown,
    ask: () => (stored instanceof Error ? Promise.reject(stored) : Promise.resolve(answer)),
    spentToday: () => 0,
    getOwnAddresses: () => [OWN],
  });
}

describe('an action a person confirmed is put to the stored limits once more', () => {
  const buyer = { counterpartyAddresses: [BUYER] };

  it.each<[string, Partial<AgentPolicy>, RegExp]>([
    ['a higher floor price', { floorPriceSatsPerCat: 21_001 }, /floor/],
    [
      'an action taken from the list',
      { allowedOperations: ['cat21_mint'] },
      /operation-kind-not-allowed/,
    ],
  ])('%s refuses the ask and the accept', async (_, change, reason) => {
    for (const intent of [ask, accept]) {
      const gate = gateOn({ ...LIMITS, ...change });
      expect(gate.evaluateAgentPolicy(intent, buyer)).toEqual({ allowed: true });
      await expect(gate.assertStillAllowed()).rejects.toThrow(reason);
    }
  });

  it('a buyer who is not on the list refuses the accept', async () => {
    const gate = gateOn({ ...LIMITS, allowedCounterparties: [OWN] });
    expect(gate.evaluateAgentPolicy(accept, buyer)).toEqual({ allowed: true });
    await expect(gate.assertStillAllowed()).rejects.toThrow(/counterparty-not-allowed/);
  });

  it.each<[string, AccountLimits | Error]>([
    ['cannot be read', 'unreadable'],
    ['are not answered', new Error('no answer')],
  ])('limits that %s refuse it', async (_, stored) => {
    const gate = gateOn(stored);
    gate.evaluateAgentPolicy(ask);
    await expect(gate.assertStillAllowed()).rejects.toThrow('policy-unreadable');
  });

  it.each<[string, AccountLimits]>([
    ['the same limits', LIMITS],
    ['agent mode off, which is for agents only', { ...LIMITS, enabled: false }],
    ['no action ticked', { ...LIMITS, enabled: false, allowedOperations: [] }],
    ['no limits', 'none'],
  ])('%s let it through', async (_, stored) => {
    const gate = gateOn(stored);
    gate.evaluateAgentPolicy(ask);
    await expect(gate.assertStillAllowed()).resolves.toBeUndefined();
  });

  it('an action for an agent needs agent mode on', async () => {
    const gate = gateOn({ ...LIMITS, enabled: false });
    gate.evaluateAgentPolicy({ ...ask, mode: 'autonomous' });
    await expect(gate.assertStillAllowed()).rejects.toThrow('agent-disabled');
  });

  it('an action that was not checked is refused', async () => {
    await expect(gateOn(LIMITS).assertStillAllowed()).rejects.toThrow('limits-not-checked');
  });
});
