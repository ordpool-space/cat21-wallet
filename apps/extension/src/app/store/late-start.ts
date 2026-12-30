import { logger } from '@shared/logger';
import {
  READ_LIMIT_MS,
  assertOwnWallet,
  endStart,
  stateAtStart,
  subscribeToStart,
} from '@shared/storage/wallet-of-window';
import { within } from '@shared/storage/within';

import { openWindow, store, whenTakenOver } from '@app/store';

import { inMemoryKeyActions } from './in-memory-key/in-memory-key.actions';
import { restoreLateSession } from './session-restore';
import { unlockOfWindow } from './unlock-id';

/**
 * Opens a late window. Its state can be old by then: another window may have removed or
 * replaced the wallet, or given it a new password. So the last step before anything is drawn
 * compares it with what is stored now. When that differs, or nobody answers, the page that says
 * the wallet could not be read stays, and nothing was written.
 */
async function openOnceAnswered() {
  await whenTakenOver;
  try {
    await restoreLateSession();
    await within(READ_LIMIT_MS, 'reading the stored wallet again', assertOwnWallet());
  } catch (error) {
    logger.error('The window was not opened after a late answer', { error: String(error) });
    endStart('failed');
    store.dispatch(inMemoryKeyActions.forgetWalletKeys());
    return;
  }
  // Locked while the wallets were compared, so the password is asked.
  if (unlockOfWindow().id === null) store.dispatch(inMemoryKeyActions.forgetWalletKeys());
  openWindow();
}

/** From the start of a page on. */
export function openLateWindow() {
  function look() {
    if (stateAtStart() !== 'late') return;
    unsubscribe();
    void openOnceAnswered();
  }
  const unsubscribe = subscribeToStart(look);
  look();
}
