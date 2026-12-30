import type { PropsWithChildren } from 'react';
import { Provider } from 'react-redux';

import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { renderHook } from '@testing-library/react';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { useCurrentNetwork, useNetworks } from './networks.selectors';
import { networksSlice } from './networks.slice';

const ownNode = {
  id: 'own-node',
  name: 'Own node',
  chainId: 1,
  url: 'https://api.hiro.so/extended/v1',
};

/** The networks a wallet reads from what an earlier one stored as JSON. */
function openStored(stored: object) {
  const store = configureStore({
    reducer: combineReducers({ networks: networksSlice.reducer }),
    preloadedState: JSON.parse(JSON.stringify({ networks: stored })),
  });
  function Wrapper({ children }: PropsWithChildren) {
    return <Provider store={store}>{children}</Provider>;
  }
  return renderHook(() => ({ current: useCurrentNetwork(), all: useNetworks() }), {
    wrapper: Wrapper,
  }).result.current;
}

describe('a stored wallet with an old network', () => {
  it.each([
    [1, 'mainnet', 'https://api.hiro.so/extended/v1', 'https://api.ordpool.space/api'],
    [
      2147483648,
      'testnet4',
      'https://api.testnet.hiro.so/extended',
      defaultNetworksKeyedById.testnet4.chain.bitcoin.bitcoinUrl,
    ],
  ])(
    'opens on its own network of chain %s, stored before a network had a bitcoin API',
    (chainId, bitcoinNetwork, url, bitcoinUrl) => {
      const { current } = openStored({
        currentNetworkId: ownNode.id,
        ids: [ownNode.id],
        entities: { [ownNode.id]: { ...ownNode, chainId, url } },
      });
      expect(current.id).toBe(ownNode.id);
      expect(current.name).toBe(ownNode.name);
      expect(current.chain.stacks.url).toBe(url);
      expect(current.chain.bitcoin.bitcoinNetwork).toBe(bitcoinNetwork);
      expect(current.chain.bitcoin.bitcoinUrl).toBe(bitcoinUrl);
    }
  );

  it.each([
    ['mainnet', 'mainnet'],
    ['testnet3', 'testnet'],
    ['testnet4', 'testnet'],
    ['signet', 'signet'],
    ['regtest', 'regtest'],
  ])('opens on its own network with its own bitcoin server, on %s', (bitcoinNetwork, mode) => {
    const bitcoinUrl = 'https://bitcoin.example/api';
    const { current, all } = openStored({
      currentNetworkId: ownNode.id,
      ids: [ownNode.id],
      entities: { [ownNode.id]: { ...ownNode, bitcoinNetwork, bitcoinUrl } },
    });
    expect(current.id).toBe(ownNode.id);
    expect(current.name).toBe(ownNode.name);
    expect(current.chain.bitcoin.bitcoinNetwork).toBe(bitcoinNetwork);
    expect(current.chain.bitcoin.mode).toBe(mode);
    expect(current.chain.bitcoin.bitcoinUrl).toBe(bitcoinUrl);
    expect(all).toEqual({ ...defaultNetworksKeyedById, [ownNode.id]: current });
  });

  it.each(Object.keys(defaultNetworksKeyedById))('opens on the built-in network %s', id => {
    const { current, all } = openStored({ currentNetworkId: id, ids: [], entities: {} });
    expect(current.id).toBe(id);
    expect(all).toEqual(defaultNetworksKeyedById);
  });

  it('opens on mainnet when the stored network is not in its list', () => {
    const { current } = openStored({ currentNetworkId: 'gone', ids: [], entities: {} });
    expect(current).toEqual(defaultNetworksKeyedById.mainnet);
  });
});
