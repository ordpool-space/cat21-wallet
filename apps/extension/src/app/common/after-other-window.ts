import { oldWindow } from '@shared/storage/wallet-of-window';

import { store } from '@app/store';
import { inMemoryKeyActions } from '@app/store/in-memory-key/in-memory-key.actions';
import { isStillIn, unlockOfWindow } from '@app/store/unlock-id';

import { closeWithLocked, closeWithRemoved } from './close-with-wallet';
import { endMissedLock, missedLockReason, subscribeToMissedLock } from './missed-lock';
import { phraseOnScreen } from './phrase-on-screen';
import { untilNoSendIsUnclear } from './sends-of-window';

const listeners = new Set<() => void>();

/** For a place that shows a Secret Key outside the store. */
export function subscribeToLock(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** This window has the keys of its wallet no more, and shows no Secret Key that was stored. */
export function forgetKeys() {
  for (const listener of [...listeners]) listener();
  store.dispatch(inMemoryKeyActions.lockWallet());
}

/** The password is asked in this window alone, whatever is open in it. */
function askForPassword() {
  for (const listener of [...listeners]) listener();
  store.dispatch(inMemoryKeyActions.forgetWalletKeys());
}

/**
 * Whether the stored Secret Key may still be shown or copied here: only in the unlock this window
 * has its keys from. It can have missed a lock, also when the wallet was unlocked again since.
 * Otherwise, and when the storage does not answer, the password is asked, and what was shown is
 * gone with its page. No reason is given there, since nothing was to be signed.
 */
export async function mayShowStoredKey() {
  const isOpen = await isStillIn(unlockOfWindow()).catch(() => false);
  if (!isOpen) askForPassword();
  return isOpen;
}

/**
 * A window that finds out at a signature that it missed a lock forgets its keys, so the password
 * is asked. The other windows hear of no lock: the wallet may be unlocked again there. A Secret
 * Key that was never stored has no password, and stays.
 */
export function forgetKeysAfterMissedLock() {
  subscribeToMissedLock(() => {
    if (missedLockReason() === null) return;
    if (phraseOnScreen() === 'unsaved') return endMissedLock();
    askForPassword();
  });
}

/**
 * What another window's lock of the wallet `walletId` names does to this one. It closes with
 * its wallet, but for a Secret Key on the screen that is stored nowhere yet. A window whose
 * wallet is not the stored one can be the only place that still shows its Secret Key: it stays,
 * and forgets the keys, so the password is asked again. A Secret Key that was never stored has
 * no password, and stays.
 */
export async function lockWindow(walletId: string | null) {
  if (oldWindow() === null) {
    if (phraseOnScreen() !== 'unsaved') await closeWithLocked(walletId);
    return;
  }
  if (store.getState().softwareKeys.ids.length === 0) return;
  forgetKeys();
}

/**
 * What another window's removal of its wallet does to this one: it closes with it, but for a
 * Secret Key on the screen and, as `closeWindow` has it, for a wallet of its own that was not the
 * one that is gone. With a transaction that may be out it closes once the answer is sure, and
 * tells of it until then.
 */
export async function leaveAfterRemoval(walletId: string | null) {
  if (phraseOnScreen() !== null) return;
  await untilNoSendIsUnclear();
  await closeWithRemoved(walletId);
}
