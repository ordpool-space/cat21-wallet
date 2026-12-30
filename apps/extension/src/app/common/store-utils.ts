// HACK -- Cat21: see matchLocalStorageToWallet.
import { ownWalletId } from '@shared/storage/wallet-of-window';

import { clientIdV1Key } from './client-id';

// LocalStorage keys kept across sign-in/signout sessions
const PERSISTENT_LOCAL_DATA: string[] = [clientIdV1Key];

export function partiallyClearLocalStorage() {
  const backup = PERSISTENT_LOCAL_DATA.map((key: string) => [key, localStorage.getItem(key)]);

  localStorage.clear();

  // Store the backup in localStorage
  backup.forEach(([key, value]) => {
    if (key === null || value === null) return;
    localStorage.setItem(key, value);
  });
  return localStorage;
}

/** HACK -- Cat21: which stored wallet the entries of the local storage belong to. */
const localStorageOwnerKey = 'cat21-wallet-of-local-storage';

/**
 * HACK -- Cat21: the service worker removes a wallet and does not reach the local storage
 * of the pages. So a page that starts with another wallet than the one its entries belong
 * to, or with none, clears them.
 */
export function matchLocalStorageToWallet() {
  const own = ownWalletId();
  if (own === undefined) return;
  const owner = own ?? 'none';
  const last = localStorage.getItem(localStorageOwnerKey);
  if (last === owner) return;
  if (last !== null) partiallyClearLocalStorage();
  localStorage.setItem(localStorageOwnerKey, owner);
}
