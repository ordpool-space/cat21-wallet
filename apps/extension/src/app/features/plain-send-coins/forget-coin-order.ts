import type { RootState } from '@app/store';

import { forgetCoinOrder } from './classify-coin';

type WalletState = Pick<RootState, 'active' | 'networks' | 'inMemoryKeys'>;

interface WalletStore {
  getState(): WalletState;
  subscribe(listener: () => void): unknown;
}

/** The account, the network and the keys, which a lock takes away. */
function scopeOf({ active, networks, inMemoryKeys }: WalletState) {
  return [active.account, networks.currentNetworkId, inMemoryKeys.keys];
}

/** A lock, another account and another network start with no order of the coins kept. */
export function forgetCoinOrderOnChange(store: WalletStore) {
  let scope = scopeOf(store.getState());
  store.subscribe(() => {
    const next = scopeOf(store.getState());
    if (next.some((part, at) => part !== scope[at])) forgetCoinOrder();
    scope = next;
  });
}
