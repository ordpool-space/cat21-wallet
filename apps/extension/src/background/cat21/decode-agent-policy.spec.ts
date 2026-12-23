import { describe, expect, it } from 'vitest';

import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';

import { decodeAgentPolicy, storedAgentAccount } from './decode-agent-policy';

const POLICY = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: ['bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'],
  allowedOperations: [...AGENT_OPERATION_KINDS],
};

function rootWith(policies: unknown): unknown {
  return { agentPolicy: { policies, spentToday: {} } };
}

describe('decodeAgentPolicy: the stored policy of one account', () => {
  it('reads the policy the wizard stores, field for field', () => {
    expect(decodeAgentPolicy(rootWith({ 'a1b2c3d4:0': POLICY }), 'a1b2c3d4:0')).toEqual(POLICY);
  });

  it('keeps an operation allowlist of known kinds', () => {
    const policy = { ...POLICY, allowedOperations: ['cat21_mint', 'cat21_place_bid'] };
    expect(decodeAgentPolicy(rootWith({ 'a1b2c3d4:0': policy }), 'a1b2c3d4:0')).toEqual(policy);
  });

  it('answers null for another account, a missing slice or a missing root', () => {
    expect(decodeAgentPolicy(rootWith({ 'a1b2c3d4:0': POLICY }), 'a1b2c3d4:1')).toBeNull();
    expect(decodeAgentPolicy({}, 'a1b2c3d4:0')).toBeNull();
    expect(decodeAgentPolicy(undefined, 'a1b2c3d4:0')).toBeNull();
  });

  it('never reads an inherited key as an account', () => {
    expect(decodeAgentPolicy(rootWith({}), 'constructor')).toBeNull();
    expect(decodeAgentPolicy(rootWith({}), '__proto__')).toBeNull();
  });

  it.each([
    ['enabled', 'yes'],
    ['maxSpendPerActionSats', -1],
    ['maxSpendPerActionSats', 1.5],
    ['maxSpendPerActionSats', '100'],
    ['dailyCapSats', Number.NaN],
    ['dailyCapSats', 2 ** 53],
    ['maxFeeRateSatPerVbyte', Number.POSITIVE_INFINITY],
    ['maxFeeRateSatPerVbyte', -0.5],
    ['floorPriceSatsPerCat', null],
    ['allowedCounterparties', 'bc1q'],
    ['allowedCounterparties', [42]],
    ['allowedOperations', 'cat21_mint'],
    ['allowedOperations', { 0: 'cat21_mint' }],
    ['allowedOperations', null],
  ])('a policy whose %s is %s is not read: null, so agent mode stays off', (field, value) => {
    const policy = { ...POLICY, [field]: value };
    expect(decodeAgentPolicy(rootWith({ 'a1b2c3d4:0': policy }), 'a1b2c3d4:0')).toBeNull();
  });

  it.each([
    ['missing', undefined],
    ['empty', []],
    ['without a known name', ['cat21_steal', 42]],
  ])('a list that is %s: agent mode off, no action allowed, the numbers stay', (_name, list) => {
    const policy = { ...POLICY, allowedOperations: list };
    expect(decodeAgentPolicy(rootWith({ 'a1b2c3d4:0': policy }), 'a1b2c3d4:0')).toEqual({
      ...POLICY,
      enabled: false,
      allowedOperations: [],
    });
  });

  it('a name the wallet does not know allows nothing, the known ones count', () => {
    const policy = { ...POLICY, allowedOperations: ['cat21_steal', 'cat21_transfer'] };
    expect(decodeAgentPolicy(rootWith({ 'a1b2c3d4:0': policy }), 'a1b2c3d4:0')).toEqual({
      ...POLICY,
      allowedOperations: ['cat21_transfer'],
    });
  });

  it('a fee rate with a fraction is a fee rate', () => {
    const policy = { ...POLICY, maxFeeRateSatPerVbyte: 2.5 };
    expect(decodeAgentPolicy(rootWith({ 'a1b2c3d4:0': policy }), 'a1b2c3d4:0')).toEqual(policy);
  });

  it('a policy missing a field is not read', () => {
    const { dailyCapSats: _dropped, ...partial } = POLICY;
    expect(decodeAgentPolicy(rootWith({ 'a1b2c3d4:0': partial }), 'a1b2c3d4:0')).toBeNull();
  });
});

describe('storedAgentAccount: a policy that may be there but cannot be read', () => {
  const ACTIVE = {
    active: { account: { fingerprint: 'a1b2c3d4', accountIndex: 0 } },
    networks: { currentNetworkId: 'mainnet', ids: [], entities: {} },
  };

  it.each([
    ['a damaged entry', { policies: { 'a1b2c3d4:0': { ...POLICY, dailyCapSats: '1' } } }],
    ['a slice that is no record', 'broken'],
    ['a policies list that is no record', { policies: [POLICY] }],
  ])('%s is damaged, and its reader throws instead of answering "no policy"', async (_l, slice) => {
    const root = { ...ACTIVE, agentPolicy: slice };
    const stored = storedAgentAccount(root, () => Promise.resolve(root));
    expect(stored?.policy).toBeNull();
    expect(stored?.policyDamaged).toBe(true);
    await expect(stored?.readPolicy()).rejects.toThrow('policy-unreadable');
  });

  it('no slice, or no entry for the account, is no policy', async () => {
    for (const root of [ACTIVE, { ...ACTIVE, agentPolicy: { policies: {} } }]) {
      const stored = storedAgentAccount(root, () => Promise.resolve(root));
      expect(stored?.policyDamaged).toBe(false);
      expect(await stored?.readPolicy()).toBeUndefined();
    }
  });
});
