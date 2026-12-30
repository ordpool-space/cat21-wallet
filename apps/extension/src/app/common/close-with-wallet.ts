import { logger } from '@shared/logger';
import { lookAtStoredWallet, walletIdOf } from '@shared/storage/wallet-of-window';
import { closeWindow } from '@shared/utils';

import { store } from '@app/store';

/**
 * Closes this window after another one has locked or removed the wallet `walletId` names, when
 * this one shows that wallet and `isMeant` says yes to what is stored. In every other case it
 * stays: the Secret Key it shows may be written down nowhere else.
 */
async function closeWith(walletId: string | null, isMeant: (storedId: string | null) => boolean) {
  if (walletId === null || walletIdOf(store.getState()) !== walletId) return;
  try {
    const { root } = await lookAtStoredWallet();
    if (isMeant(walletIdOf(root))) closeWindow();
  } catch (error) {
    logger.error('The window stays open', { error: String(error) });
  }
}

export function closeWithLocked(walletId: string | null) {
  return closeWith(walletId, storedId => storedId === walletId);
}

export function closeWithRemoved(walletId: string | null) {
  return closeWith(walletId, storedId => storedId === null);
}
