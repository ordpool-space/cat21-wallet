import { limitsInStorage } from '@tests/unit/limits-in-storage';
import { describe, expect, it } from 'vitest';

import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';

import { storedAgentAccount } from './decode-agent-policy';

const POLICY = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: ['bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'],
  allowedOperations: [...AGENT_OPERATION_KINDS],
};

/** The policy an agent call reads for `accountId` while storage holds `accounts`. */
async function decodeAgentPolicy(accounts: unknown, accountId: string) {
  const limits = await limitsInStorage(() => accounts)(accountId);
  return typeof limits === 'object' ? limits : null;
}

describe('decodeAgentPolicy: the stored policy of one account', () => {
  it('reads the policy the wizard stores, field for field', async () => {
    expect(await decodeAgentPolicy({ 'a1b2c3d4:0': POLICY }, 'a1b2c3d4:0')).toEqual(POLICY);
  });

  it('keeps an operation allowlist of known kinds', async () => {
    const policy = { ...POLICY, allowedOperations: ['cat21_mint', 'cat21_place_bid'] };
    expect(await decodeAgentPolicy({ 'a1b2c3d4:0': policy }, 'a1b2c3d4:0')).toEqual(policy);
  });

  it('answers null for another account and an empty list', async () => {
    expect(await decodeAgentPolicy({ 'a1b2c3d4:0': POLICY }, 'a1b2c3d4:1')).toBeNull();
    expect(await decodeAgentPolicy({}, 'a1b2c3d4:0')).toBeNull();
  });

  it('never reads an inherited key as an account', async () => {
    expect(await decodeAgentPolicy({}, 'constructor')).toBeNull();
    expect(await decodeAgentPolicy({}, '__proto__')).toBeNull();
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
  ])('a policy whose %s is %s is not read: null, so agent mode stays off', async (field, value) => {
    const policy = { ...POLICY, [field]: value };
    expect(await decodeAgentPolicy({ 'a1b2c3d4:0': policy }, 'a1b2c3d4:0')).toBeNull();
  });

  it.each([
    ['missing', undefined],
    ['empty', []],
    ['without a known name', ['cat21_steal', 42]],
  ])(
    'a list that is %s: agent mode off, no action allowed, the numbers stay',
    async (_name, list) => {
      const policy = { ...POLICY, allowedOperations: list };
      expect(await decodeAgentPolicy({ 'a1b2c3d4:0': policy }, 'a1b2c3d4:0')).toEqual({
        ...POLICY,
        enabled: false,
        allowedOperations: [],
      });
    }
  );

  it('a name the wallet does not know allows nothing, the known ones count', async () => {
    const policy = { ...POLICY, allowedOperations: ['cat21_steal', 'cat21_transfer'] };
    expect(await decodeAgentPolicy({ 'a1b2c3d4:0': policy }, 'a1b2c3d4:0')).toEqual({
      ...POLICY,
      allowedOperations: ['cat21_transfer'],
    });
  });

  it('a fee rate with a fraction is a fee rate', async () => {
    const policy = { ...POLICY, maxFeeRateSatPerVbyte: 2.5 };
    expect(await decodeAgentPolicy({ 'a1b2c3d4:0': policy }, 'a1b2c3d4:0')).toEqual(policy);
  });

  it('a policy missing a field is not read', async () => {
    const { dailyCapSats: _dropped, ...partial } = POLICY;
    expect(await decodeAgentPolicy({ 'a1b2c3d4:0': partial }, 'a1b2c3d4:0')).toBeNull();
  });
});

describe('storedAgentAccount: a policy that may be there but cannot be read', () => {
  const ACTIVE = {
    active: { account: { fingerprint: 'a1b2c3d4', accountIndex: 0 } },
    networks: { currentNetworkId: 'mainnet', ids: [], entities: {} },
  };
  /** A network the person added, whose bitcoin API is at `bitcoinUrl`. */
  function ownNetwork(bitcoinUrl: string) {
    const own = {
      id: 'own',
      name: 'Own',
      url: 'http://localhost:3999',
      chainId: 2147483648,
      bitcoinNetwork: 'regtest',
      bitcoinUrl,
    };
    return { currentNetworkId: 'own', ids: ['own'], entities: { own } };
  }

  it.each([
    [
      'a damaged entry',
      limitsInStorage(() => ({ 'a1b2c3d4:0': { ...POLICY, dailyCapSats: '1' } })),
    ],
    ['a list of limits that is no record', limitsInStorage(() => [POLICY])],
    ['storage without an answer', () => Promise.reject(new Error('no answer'))],
  ])(
    '%s is damaged, and its reader throws instead of answering "no policy"',
    async (_l, limits) => {
      const stored = await storedAgentAccount(ACTIVE, () => Promise.resolve(ACTIVE), limits);
      expect(stored?.policy).toBeNull();
      expect(stored?.policyDamaged).toBe(true);
      await expect(stored?.readPolicy()).rejects.toThrow('policy-unreadable');
    }
  );

  it('no entry for the account is no policy', async () => {
    const stored = await storedAgentAccount(
      ACTIVE,
      () => Promise.resolve(ACTIVE),
      limitsInStorage(() => ({}))
    );
    expect(stored?.policyDamaged).toBe(false);
    expect(await stored?.readPolicy()).toBeUndefined();
  });

  it('limits in the stored root count for nothing', async () => {
    const root = { ...ACTIVE, agentPolicy: { policies: { 'a1b2c3d4:0': POLICY } } };
    const stored = await storedAgentAccount(
      root,
      () => Promise.resolve(root),
      limitsInStorage(() => ({}))
    );
    expect(stored?.policy).toBeNull();
    expect(stored?.policyDamaged).toBe(false);
  });

  it.each([
    [
      'another account',
      { ...ACTIVE, active: { account: { fingerprint: 'a1b2c3d4', accountIndex: 1 } } },
    ],
    [
      'another network',
      { ...ACTIVE, networks: { ...ACTIVE.networks, currentNetworkId: 'testnet' } },
    ],
    [
      'another network of the same kind',
      { ...ACTIVE, networks: { ...ACTIVE.networks, currentNetworkId: 'testnet4' } },
      { ...ACTIVE, networks: { ...ACTIVE.networks, currentNetworkId: 'testnet' } },
    ],
    [
      'another server of the same network',
      { ...ACTIVE, networks: ownNetwork('http://localhost:2') },
      { ...ACTIVE, networks: ownNetwork('http://localhost:1') },
    ],
    ['no account', { ...ACTIVE, active: { account: null } }],
    ['no wallet', undefined],
    ['an unreadable state', { ...ACTIVE, active: 'corrupt' }, ACTIVE, 'storage-failed'],
    ['a state without the active account', { ...ACTIVE, active: {} }, ACTIVE, 'storage-failed'],
  ])('%s by the time the policy is read again: refused', async (...row) => {
    const [, now, before = ACTIVE, reason = 'account-changed'] = row;
    let root: unknown = before;
    const stored = await storedAgentAccount(
      root,
      () => Promise.resolve(root),
      () => Promise.resolve(POLICY)
    );
    expect(await stored?.readPolicy()).toEqual(POLICY);
    root = now;
    await expect(stored?.readPolicy()).rejects.toMatchObject({ reason });
    root = structuredClone(before);
    expect(await stored?.readPolicy()).toEqual(POLICY);
  });
});
