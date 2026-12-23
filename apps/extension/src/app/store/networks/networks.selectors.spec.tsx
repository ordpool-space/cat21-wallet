import { Provider } from 'react-redux';

import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ChainId, defaultCurrentNetwork, defaultNetworksKeyedById } from '@leather.io/models';

import { decodeWalletProbeState } from '@background/cat21/decode-wallet-probe-state';

import { useCurrentNetwork, useCurrentNetworkId, useNetworks } from './networks.selectors';
import { type PersistedNetworkConfiguration, networksSlice } from './networks.slice';

/** The network the pages of the wallet are on, and that the service worker is on the same one. */

vi.mock('@app/store', () => ({}));

function added(id: string): PersistedNetworkConfiguration {
  return {
    id,
    name: 'My node',
    chainId: ChainId.Testnet,
    url: 'http://localhost:3999',
    bitcoinNetwork: 'regtest',
    mode: 'regtest',
    bitcoinUrl: 'http://localhost:4010',
  };
}

function walletWith(currentNetworkId: string, entry?: PersistedNetworkConfiguration) {
  return walletOn({
    currentNetworkId,
    ids: entry ? [entry.id] : [],
    entities: entry ? { [entry.id]: entry } : {},
  });
}

function walletOn(networks: {
  currentNetworkId: string;
  ids: string[];
  entities: Record<string, PersistedNetworkConfiguration>;
}) {
  const store = configureStore({
    reducer: combineReducers({ networks: networksSlice.reducer }),
    preloadedState: { networks },
  });
  const { result } = renderHook(
    () => ({ id: useCurrentNetworkId(), network: useCurrentNetwork(), all: useNetworks() }),
    { wrapper: ({ children }) => <Provider store={store}>{children}</Provider> }
  );
  return {
    ...result.current,
    inServiceWorker: decodeWalletProbeState({ networks }).networkConfiguration,
  };
}

describe('the network the wallet is on', () => {
  it.each(Object.keys(defaultNetworksKeyedById))(
    'is its own %s, also where an added network is stored under that id',
    id => {
      const { network, inServiceWorker, ...wallet } = walletWith(id, added(id));
      expect(wallet.id).toBe(id);
      expect(network).toEqual({ ...defaultNetworksKeyedById }[id]);
      expect(inServiceWorker).toEqual(network);
      expect(wallet.all).toEqual(defaultNetworksKeyedById);
    }
  );

  it('is the added one that is selected', () => {
    const { network, inServiceWorker, ...wallet } = walletWith('my-node', added('my-node'));
    expect(wallet.id).toBe('my-node');
    expect(network.chain.bitcoin.bitcoinUrl).toBe('http://localhost:4010');
    expect(inServiceWorker).toEqual(network);
    expect(Object.keys(wallet.all)).toEqual([...Object.keys(defaultNetworksKeyedById), 'my-node']);
  });

  it('has the id it is stored under, whatever id its entry names', () => {
    const { id, network, inServiceWorker } = walletOn({
      currentNetworkId: 'x',
      ids: ['x'],
      entities: { x: added('mainnet') },
    });
    expect(id).toBe('x');
    expect(network.chain.bitcoin.bitcoinUrl).toBe('http://localhost:4010');
    expect(inServiceWorker).toEqual(network);
  });

  it('has the id of mainnet too when the selection names no network', () => {
    const { id, network, inServiceWorker } = walletWith('nowhere');
    expect(id).toBe('mainnet');
    expect(network).toBe(defaultCurrentNetwork);
    expect(inServiceWorker).toBe(defaultCurrentNetwork);
  });
});
