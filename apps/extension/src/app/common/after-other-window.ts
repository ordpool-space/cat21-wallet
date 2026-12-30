import { assertOwnWallet, oldWindow } from '@shared/storage/wallet-of-window';
import { within } from '@shared/storage/within';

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

/** How long a person waits for the storage before its answer counts as missing. */
const LOCK_LIMIT_MS = 3_000;

/**
 * Whether the wallet is still in the unlock this window has its keys from. It can have missed a
 * lock, also when the wallet was unlocked again since. `unsure` when the storage does not say,
 * and when the wallet is not the stored one any more: that ends the unlock too, without a lock.
 */
function lockOfWindow(): Promise<'open' | 'locked' | 'unsure'> {
  async function look() {
    if (await isStillIn(unlockOfWindow())) return 'open';
    // A removal takes the wallet first and the unlock after it, so this read comes second.
    await assertOwnWallet();
    return 'locked';
  }
  return within(LOCK_LIMIT_MS, 'reading the lock', look()).catch(() => 'unsure');
}

/**
 * Whether the stored Secret Key may be shown or copied here: only while the wallet is surely open.
 * Otherwise the password is asked, and what was shown is gone with its page. No reason is given
 * there, since nothing was to be signed. Words a person already sees go only for a sure lock:
 * they can be the last place these words are read in. A window whose wallet is not the stored one
 * stays on the page: the password page could leave no way back to them, and its notice asks for
 * the password of that wallet itself.
 */
export async function mayShowStoredKey(areShown: () => boolean) {
  const lock = await lockOfWindow();
  if (lock === 'open') return true;
  if (lock === 'locked' || (!areShown() && oldWindow() === null)) askForPassword();
  return false;
}

/** For words that are shown when a person comes back to the window. */
export async function hideStoredKeyIfLocked() {
  if ((await lockOfWindow()) === 'locked') askForPassword();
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
