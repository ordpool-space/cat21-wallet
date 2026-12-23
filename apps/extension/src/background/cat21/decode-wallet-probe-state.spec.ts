import { ChainId } from '@stacks/network';
import { describe, expect, it } from 'vitest';

import { defaultCurrentNetwork, defaultNetworksKeyedById } from '@leather.io/models';

import { decodeWalletProbeState } from './decode-wallet-probe-state';
import capturedRoot from './fixtures/persist-root.captured.json';

const DEFAULT_STATE = {
  network: 'mainnet' as const,
  bitcoinNetwork: null,
  networkConfiguration: defaultCurrentNetwork,
  accountId: '',
  activeAccountAddress: undefined,
  agentModeEnabled: false,
};

/**
 * A stored root as redux-persist writes it here: one entry per slice, each
 * the slice object itself (`redux-persist.ts`, `serialize: false`), the form
 * `fixtures/persist-root.captured.json` shows.
 */
function persistedRoot(slices: Record<string, unknown>): Record<string, unknown> {
  return { ...slices };
}

const LIMITS = {
  enabled: true,
  maxSpendPerActionSats: 1_000,
  dailyCapSats: 5_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};

describe('decodeWalletProbeState on a root captured from the built extension', () => {
  it('reads network, active account and agent mode from the stored object form', () => {
    expect(decodeWalletProbeState(capturedRoot)).toEqual({
      network: 'mainnet',
      bitcoinNetwork: 'mainnet',
      networkConfiguration: defaultNetworksKeyedById.mainnet,
      accountId: 'e87a850b:0',
      activeAccountAddress: undefined,
      agentModeEnabled: false,
    });
  });
});

describe('decodeWalletProbeState fail-closed behaviour', () => {
  it('returns DEFAULT_STATE when the stored root is missing or not an object of slices', () => {
    expect(decodeWalletProbeState(undefined)).toEqual(DEFAULT_STATE);
    expect(decodeWalletProbeState(null)).toEqual(DEFAULT_STATE);
    expect(decodeWalletProbeState({ wrong: 'shape' })).toEqual(DEFAULT_STATE);
    expect(decodeWalletProbeState(42)).toEqual(DEFAULT_STATE);
  });

  it('returns DEFAULT_STATE for a string, which is not the stored form', () => {
    expect(decodeWalletProbeState('not-json')).toEqual(DEFAULT_STATE);
    expect(decodeWalletProbeState('{malformed')).toEqual(DEFAULT_STATE);
  });

  it('returns DEFAULT_STATE when the stored root is an array or a primitive', () => {
    expect(decodeWalletProbeState([])).toEqual(DEFAULT_STATE);
    expect(decodeWalletProbeState('a-string-value')).toEqual(DEFAULT_STATE);
    expect(decodeWalletProbeState(0)).toEqual(DEFAULT_STATE);
  });

  it('returns DEFAULT_STATE when a slice is not an object', () => {
    expect(decodeWalletProbeState({ networks: 'malformed{' })).toEqual(DEFAULT_STATE);
  });

  it('returns DEFAULT_STATE for an empty envelope (fresh-install wallet)', () => {
    expect(decodeWalletProbeState(persistedRoot({}))).toEqual(DEFAULT_STATE);
  });
});

describe('decodeWalletProbeState network normalisation', () => {
  it("maps currentNetworkId 'mainnet' → network: 'mainnet'", () => {
    const root = persistedRoot({ networks: { currentNetworkId: 'mainnet' } });
    expect(decodeWalletProbeState(root).network).toBe('mainnet');
  });

  it("maps every non-mainnet network id → 'testnet' (testnet, testnet4, signet, regtest, …)", () => {
    for (const id of ['testnet', 'testnet4', 'signet', 'sbtcTestnet', 'sbtcDevenv', 'devnet']) {
      const root = persistedRoot({ networks: { currentNetworkId: id } });
      expect(decodeWalletProbeState(root).network).toBe('testnet');
    }
  });

  it('returns DEFAULT_STATE.network when the networks slice exists but lacks currentNetworkId', () => {
    const root = persistedRoot({ networks: { ids: [], entities: {} } });
    expect(decodeWalletProbeState(root).network).toBe('mainnet');
  });
});

describe('decodeWalletProbeState accountId + agentMode wire', () => {
  it("returns accountId '' + agentModeEnabled false when neither active nor agentPolicy slices exist", () => {
    const root = persistedRoot({ networks: { currentNetworkId: 'mainnet' } });
    const state = decodeWalletProbeState(root);
    expect(state.accountId).toBe('');
    expect(state.agentModeEnabled).toBe(false);
  });

  it('reads the active account id from the active slice (fingerprint:accountIndex)', () => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'mainnet' },
      active: { account: { fingerprint: 'fp', accountIndex: 0 } },
    });
    expect(decodeWalletProbeState(root).accountId).toBe('fp:0');
  });

  it('returns agentModeEnabled true when the active account has an enabled policy', () => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'mainnet' },
      active: { account: { fingerprint: 'fp', accountIndex: 0 } },
      agentPolicy: { policies: { 'fp:0': LIMITS }, spentToday: {} },
    });
    expect(decodeWalletProbeState(root).agentModeEnabled).toBe(true);
  });

  it.each([
    ['no list of allowed actions', { ...LIMITS, allowedOperations: undefined }],
    ['an empty list', { ...LIMITS, allowedOperations: [] }],
    ['no known name in the list', { ...LIMITS, allowedOperations: ['cat21_steal'] }],
    ['a list that is no list', { ...LIMITS, allowedOperations: 'cat21_mint' }],
  ])('returns agentModeEnabled false with %s', (_name, policy) => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'mainnet' },
      active: { account: { fingerprint: 'fp', accountIndex: 0 } },
      agentPolicy: { policies: { 'fp:0': policy }, spentToday: {} },
    });
    expect(decodeWalletProbeState(root).agentModeEnabled).toBe(false);
  });

  it('returns agentModeEnabled false when the active account has a disabled policy', () => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'mainnet' },
      active: { account: { fingerprint: 'fp', accountIndex: 0 } },
      agentPolicy: { policies: { 'fp:0': { enabled: false } }, spentToday: {} },
    });
    expect(decodeWalletProbeState(root).agentModeEnabled).toBe(false);
  });

  it('returns agentModeEnabled false when there is no policy for the active account', () => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'mainnet' },
      active: { account: { fingerprint: 'fp', accountIndex: 0 } },
      agentPolicy: { policies: { 'other-fp:1': { enabled: true } }, spentToday: {} },
    });
    expect(decodeWalletProbeState(root).agentModeEnabled).toBe(false);
  });

  it("returns accountId '' for a malformed active slice (null account)", () => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'mainnet' },
      active: { account: null },
    });
    expect(decodeWalletProbeState(root).accountId).toBe('');
  });

  it("returns accountId '' when fingerprint is empty", () => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'mainnet' },
      active: { account: { fingerprint: '', accountIndex: 0 } },
    });
    expect(decodeWalletProbeState(root).accountId).toBe('');
  });

  it("returns accountId '' when accountIndex is non-integer", () => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'mainnet' },
      active: { account: { fingerprint: 'fp', accountIndex: 0.5 } },
    });
    expect(decodeWalletProbeState(root).accountId).toBe('');
  });
});

describe('decodeWalletProbeState always returns activeAccountAddress: undefined (iter-12g contract)', () => {
  it('never returns a defined activeAccountAddress regardless of slice content (popup-tied derivation)', () => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'mainnet' },
      agentPolicy: { policies: {}, spentToday: {} },
    });
    expect(decodeWalletProbeState(root).activeAccountAddress).toBeUndefined();
  });
});

describe('decodeWalletProbeState bitcoinNetwork (the network named in the hello)', () => {
  it.each([
    ['mainnet', 'mainnet'],
    ['testnet', 'testnet3'],
    ['testnet4', 'testnet4'],
    ['signet', 'signet'],
    ['regtest', 'regtest'],
    // The regtest harness runs the wallet on this built-in id.
    ['sbtcDevenv', 'regtest'],
  ])('reads the Bitcoin network of the built-in network %s as %s', (id, expected) => {
    const root = persistedRoot({ networks: { currentNetworkId: id } });
    expect(decodeWalletProbeState(root).bitcoinNetwork).toBe(expected);
  });

  it('reads a network the user added from its stored flat entity, as the popup does', () => {
    const root = persistedRoot({
      networks: {
        currentNetworkId: 'my-node',
        ids: ['my-node'],
        entities: {
          'my-node': {
            id: 'my-node',
            name: 'My node',
            chainId: ChainId.Testnet,
            url: 'http://localhost:3999',
            bitcoinNetwork: 'signet',
            mode: 'signet',
            bitcoinUrl: 'http://localhost:3002/api',
          },
        },
      },
    });
    const state = decodeWalletProbeState(root);
    expect(state.bitcoinNetwork).toBe('signet');
    expect(state.networkConfiguration.chain.bitcoin.bitcoinUrl).toBe('http://localhost:3002/api');
  });

  it('reads a missing currentNetworkId as the install default, mainnet', () => {
    const root = persistedRoot({ networks: { ids: [], entities: {} } });
    expect(decodeWalletProbeState(root).bitcoinNetwork).toBe('mainnet');
  });

  it('is null for an unknown network id without an entity', () => {
    const root = persistedRoot({ networks: { currentNetworkId: 'nowhere' } });
    expect(decodeWalletProbeState(root).bitcoinNetwork).toBeNull();
  });

  it('resolves the configuration of an unknown id to the install default, as the popup does', () => {
    const root = persistedRoot({ networks: { currentNetworkId: 'nowhere' } });
    expect(decodeWalletProbeState(root).networkConfiguration).toBe(defaultCurrentNetwork);
  });

  it('is null for an id that names a property of every object, not a network', () => {
    const root = persistedRoot({ networks: { currentNetworkId: 'constructor' } });
    expect(decodeWalletProbeState(root).bitcoinNetwork).toBeNull();
  });

  it('is null for an added network stored without its fields, instead of a guessed network', () => {
    const root = persistedRoot({
      networks: { currentNetworkId: 'odd', entities: { odd: { id: 'odd' } } },
    });
    expect(decodeWalletProbeState(root).bitcoinNetwork).toBeNull();
  });

  it('is null while the networks slice is missing', () => {
    expect(decodeWalletProbeState(persistedRoot({})).bitcoinNetwork).toBeNull();
  });
});
