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

/** The entry without one of the fields every network has, each in turn. */
const incomplete = (['id', 'name', 'url', 'chainId'] as const).map(field => ({
  ...added,
  [field]: undefined,
}));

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

  it.each([null, undefined, 'my node', {}, ...incomplete])(
    'leads to mainnet where its entry is no network: %j',
    entry => {
      const networks = { ids: [added.id], entities: { [added.id]: entry } };
      expect(
        migrateToKnownNetwork({ networks: { ...networks, currentNetworkId: added.id } })
      ).toEqual({ networks: { ...networks, currentNetworkId: 'mainnet' } });
    }
  );

  it('is put right when the store of the version before is opened', async () => {
    if (!persistConfig.migrate || persistConfig.version === undefined)
      throw new Error('the store has no migrations');
    const state = { ...storedOn('sbtcDevenv'), _persist: { version: 3, rehydrated: true } };
    expect(await persistConfig.migrate(state, persistConfig.version)).toMatchObject({
      networks: { currentNetworkId: WalletDefaultNetworkConfigurationIds.mainnet },
    });
  });
});

describe('a network a person added under the id of one of the wallet’s own', () => {
  const builtIn = Object.keys(defaultNetworksKeyedById);

  function storedUnder(id: string, currentNetworkId: string) {
    return {
      settings: { userSelectedTheme: 'dark' },
      networks: {
        currentNetworkId,
        ids: [added.id, id],
        entities: { [added.id]: added, [id]: { ...added, id } },
      },
    };
  }

  it('is tested for every network of the wallet', () => {
    expect(builtIn.toSorted()).toEqual([
      'devnet',
      'mainnet',
      'regtest',
      'signet',
      'testnet',
      'testnet4',
    ]);
  });

  it.each(builtIn)('gets an id of its own and the selection follows it: %s', id => {
    expect(migrateToKnownNetwork(storedUnder(id, id))).toEqual(
      storedUnder(`${id}-added`, `${id}-added`)
    );
  });

  it.each(builtIn)('gets an id of its own and another selection stays: %s', id => {
    expect(migrateToKnownNetwork(storedUnder(id, added.id))).toEqual(
      storedUnder(`${id}-added`, added.id)
    );
  });

  it('leaves a selection of another network of the wallet where it is', () => {
    expect(migrateToKnownNetwork(storedUnder('testnet', 'signet'))).toEqual(
      storedUnder('testnet-added', 'signet')
    );
  });

  it('stays as it is when the migration runs again', () => {
    const once = migrateToKnownNetwork(storedUnder('testnet', 'testnet'));
    expect(migrateToKnownNetwork(once)).toBe(once);
  });

  it('takes no id another added network has', () => {
    const first = { ...added, id: 'testnet-added', name: 'First' };
    const second = { ...added, id: 'testnet-added-2', name: 'Second' };
    function under(id: string) {
      return {
        networks: {
          currentNetworkId: id,
          ids: [first.id, id, second.id],
          entities: { [first.id]: first, [second.id]: second, [id]: { ...added, id } },
        },
      };
    }
    expect(migrateToKnownNetwork(under('testnet'))).toEqual(under('testnet-added-3'));
  });

  it('does not take in a selection that named no network', () => {
    expect(migrateToKnownNetwork(storedUnder('testnet', 'testnet-added'))).toEqual(
      storedUnder('testnet-added', 'mainnet')
    );
  });

  it.each([null, {}, ...incomplete])(
    'is left alone where the entry under the id is no network: %j',
    entry => {
      const state = {
        networks: { currentNetworkId: 'testnet', ids: ['testnet'], entities: { testnet: entry } },
      };
      expect(migrateToKnownNetwork(state)).toBe(state);
    }
  );
});
