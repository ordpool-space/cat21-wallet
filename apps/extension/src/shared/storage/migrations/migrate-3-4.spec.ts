import { describe, expect, it } from 'vitest';

import { WalletDefaultNetworkConfigurationIds, defaultNetworksKeyedById } from '@leather.io/models';

import { persistConfig } from '../redux-persist';
import { migrateToKnownNetwork } from './migrate-3-4';

/** A network a person added, as the store keeps it. */
const added = {
  id: 'my-node',
  name: 'My node',
  chainId: 2147483648,
  url: 'https://node.example.org',
  bitcoinNetwork: 'regtest',
  mode: 'regtest',
  bitcoinUrl: 'https://node.example.org/api',
};

function storedOn(currentNetworkId: unknown) {
  return {
    settings: { userSelectedTheme: 'dark' },
    networks: { currentNetworkId, ids: [added.id], entities: { [added.id]: added } },
  };
}

describe('a stored network selection', () => {
  it.each(['sbtcTestnet', 'sbtcDevenv', 'constructor', '', 7, null])(
    'that names no network of the wallet leads to mainnet and changes nothing else: %j',
    id => {
      expect(migrateToKnownNetwork(storedOn(id))).toEqual(storedOn('mainnet'));
    }
  );

  it.each([...Object.keys(defaultNetworksKeyedById), added.id])('stays: %s', id => {
    const state = storedOn(id);
    expect(migrateToKnownNetwork(state)).toBe(state);
  });

  it('stays a person’s own network that has the name of one the wallet does not have', () => {
    const state = {
      networks: { currentNetworkId: 'sbtcDevenv', entities: { sbtcDevenv: added } },
    };
    expect(migrateToKnownNetwork(state)).toBe(state);
  });

  it('is left alone where nothing is stored', () => {
    expect(migrateToKnownNetwork({})).toEqual({});
    expect(migrateToKnownNetwork({ networks: { entities: {} } })).toEqual({
      networks: { entities: {} },
    });
  });

  it('is put right when the store of the version before is opened', async () => {
    if (!persistConfig.migrate || persistConfig.version === undefined)
      throw new Error('the store has no migrations');
    const state = { ...storedOn('sbtcDevenv'), _persist: { version: 3, rehydrated: true } };
    expect(await persistConfig.migrate(state, persistConfig.version)).toMatchObject({
      networks: { currentNetworkId: WalletDefaultNetworkConfigurationIds.mainnet },
    });
  });
});
