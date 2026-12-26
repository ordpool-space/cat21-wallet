import { decryptMnemonic as decrypt } from '@stacks/encryption';
import z from 'zod';

import { logger } from '@shared/logger';
/* HACK -- Cat21: see `UNLOCKED_KEY`. */
import { readUnlock } from '@shared/storage/goes-with-wallet';
import { UNLOCKED_KEY, UNLOCK_ID_KEY, newUnlockId } from '@shared/storage/unlocked-key';
// HACK -- Cat21: see `initalizeWalletSession`.
import {
  ownWalletId,
  stateAtStart,
  subscribeToStart,
  whileOwnWallet,
} from '@shared/storage/wallet-of-window';

import { store } from '@app/store';
import { selectSoftwareKeys } from '@app/store/software-keys/software-key.selectors';

import { inMemoryKeyActions } from './in-memory-key/in-memory-key.actions';
import { isStillIn, keepUnlockId, unlockOfWindow } from './unlock-id';

export async function initalizeWalletSession(encryptionKey: string) {
  /* HACK -- Cat21: the key, the entry that says it is there and the id of this unlock, in
     one step, while the wallet the key opens is the stored one. Upstream:
  return chrome.storage.session.set({ encryptionKey });
  */
  const unlockId = newUnlockId(ownWalletId() ?? '');
  keepUnlockId(unlockId);
  await whileOwnWallet(() =>
    chrome.storage.session.set({
      encryptionKey,
      [UNLOCKED_KEY]: true,
      [UNLOCK_ID_KEY]: unlockId,
    })
  );
}

export async function clearWalletSession() {
  /* HACK -- Cat21: see `initalizeWalletSession`. Upstream:
  return chrome.storage.session.remove('encryptionKey');
  */
  return chrome.storage.session.remove(['encryptionKey', UNLOCKED_KEY, UNLOCK_ID_KEY]);
}

async function getWalletSessionKey() {
  /* HACK -- Cat21: with the id of the unlock it belongs to, and only of the stored wallet. Upstream:
  const key = await chrome.storage.session.get(['encryptionKey']);
  */
  const key = await readUnlock();
  keepUnlockId(key[UNLOCK_ID_KEY]);
  return z.string().safeParse(key.encryptionKey);
}

/* HACK -- Cat21: the encrypted software keys reach the store only when
   redux-persist rehydrates from chrome.storage.local, while the session key
   comes from chrome.storage.session. Either read can finish first. Reading the
   keys before rehydration decrypts an empty list and the popup boots to the
   Unlock screen although the session key exists, so the restore waits for
   the end of the start (`endStart`). Answers whether the state was taken over. */
function whenStartEnded() {
  return new Promise<boolean>(resolve => {
    function look() {
      if (stateAtStart() === 'reading') return;
      unsubscribe();
      resolve(stateAtStart() === 'loaded');
    }
    const unsubscribe = subscribeToStart(look);
    look();
  });
}

export async function restoreWalletSession() {
  const keyResult = await getWalletSessionKey();

  if (!keyResult.success) return;
  // HACK -- Cat21: see its use below.
  const unlock = unlockOfWindow();

  /* HACK -- Cat21: see `whenStartEnded` */
  if (!(await whenStartEnded())) return;

  try {
    const encryptedKeys = selectSoftwareKeys(store.getState());

    const decryptedKeys = await Promise.all(
      encryptedKeys.map(async softwareKey => ({
        fingerprint: softwareKey.id,
        secretKey: await decrypt(softwareKey.encryptedSecretKey, keyResult.data),
      }))
    );

    /* HACK -- Cat21: the wallet can be locked while this window reads and decrypts, and it
       does not listen for that yet. Without an answer it asks for the password too. */
    if (!(await isStillIn(unlock).catch(() => false))) return;

    store.dispatch(inMemoryKeyActions.setWalletKeys(decryptedKeys));
  } catch {
    logger.error('Failed to decrypt secret key');
  }
}
