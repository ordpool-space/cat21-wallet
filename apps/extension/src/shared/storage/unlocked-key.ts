/**
 * The entry in `chrome.storage.session` that says the wallet is unlocked. It is
 * written and removed in one step with the session key, so the background learns
 * that the key is there without reading it.
 */
export const UNLOCKED_KEY = 'walletUnlocked';

/**
 * The entry in `chrome.storage.session` with a random id for this unlock,
 * written and removed in the same steps. It begins with the name of the wallet
 * that is unlocked, so it counts for no other one. Two reads of the same id have no lock
 * between them. It is compared only: it opens nothing, and stands in no log.
 */
export const UNLOCK_ID_KEY = 'walletUnlockId';

export function newUnlockId(walletId: string) {
  return `${walletId}:${crypto.randomUUID()}`;
}

export function isUnlockOf(unlockId: unknown, walletId: string | null) {
  if (walletId === null || walletId === '') return false;
  return typeof unlockId === 'string' && unlockId.startsWith(`${walletId}:`);
}
