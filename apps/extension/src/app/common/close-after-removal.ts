import { logger } from '@shared/logger';
import { holdsWallet, lookAtStoredWallet } from '@shared/storage/wallet-of-window';
import { closeWindow } from '@shared/utils';

import { store } from '@app/store';

/** A window can be the last place that shows a Secret Key no storage holds. */
function showsUnsavedKey() {
  const state = store.getState();
  return !holdsWallet(state) && Object.keys(state.inMemoryKeys.keys).length > 0;
}

/**
 * Closes this window once another one has removed the wallet. While a wallet is stored,
 * this window's or another one, it stays: what it shows may be written down nowhere else.
 */
export async function closeAfterRemoval() {
  try {
    const { root } = await lookAtStoredWallet();
    if (holdsWallet(root) || showsUnsavedKey()) return;
    closeWindow();
  } catch (error) {
    logger.error('The window stays open', { error: String(error) });
  }
}
