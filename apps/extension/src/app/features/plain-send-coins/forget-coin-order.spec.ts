import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { afterEach, expect, it, vi } from 'vitest';

import { activeSlice, userSwitchesAccount } from '@app/store/active/active.slice';
import { inMemoryKeySlice } from '@app/store/in-memory-key/in-memory-key.slice';
import { networksSlice } from '@app/store/networks/networks.slice';

import { forgetCoinOrderOnChange } from './forget-coin-order';

const forgetCoinOrder = vi.hoisted(() => vi.fn());
vi.mock('./classify-coin', () => ({ forgetCoinOrder }));

afterEach(() => forgetCoinOrder.mockReset());

const fingerprint = '73c5da0a';

function unlockedStore() {
  const store = configureStore({
    reducer: combineReducers({
      active: activeSlice.reducer,
      networks: networksSlice.reducer,
      inMemoryKeys: inMemoryKeySlice.reducer,
    }),
  });
  store.dispatch(userSwitchesAccount({ fingerprint, accountIndex: 0 }));
  store.dispatch(inMemoryKeySlice.actions.setWalletKeys([{ fingerprint, secretKey: 'a key' }]));
  forgetCoinOrderOnChange(store);
  return store;
}

it.each([
  ['a lock', inMemoryKeySlice.actions.lockWallet()],
  ['another account', userSwitchesAccount({ fingerprint, accountIndex: 1 })],
  ['another network', networksSlice.actions.changeNetwork('regtest')],
])('%s forgets the order of the coins', (_, change) => {
  const store = unlockedStore();
  store.dispatch(change);
  expect(forgetCoinOrder).toHaveBeenCalledTimes(1);
});

it('any other change of the store keeps it', () => {
  const store = unlockedStore();
  store.dispatch({ type: 'something else' });
  store.dispatch(networksSlice.actions.removeNetwork('mine'));
  expect(forgetCoinOrder).not.toHaveBeenCalled();
});
