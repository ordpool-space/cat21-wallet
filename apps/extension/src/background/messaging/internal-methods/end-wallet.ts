import { logger } from '@shared/logger';
import type { EndWalletAnswer } from '@shared/messages';
import { clearChromeStorage } from '@shared/storage/goes-with-wallet';
import { StoredWalletError } from '@shared/storage/wallet-of-window';

/**
 * Removes the wallet a window names, while it is the stored one. The service worker does
 * it, so the wallet is gone also when that window closes in the same moment.
 */
export async function removeWallet(walletId: string | null): Promise<EndWalletAnswer> {
  try {
    await clearChromeStorage(walletId);
    return { result: 'done' };
  } catch (error) {
    logger.error('The stored wallet was not removed', { error: String(error) });
    return {
      result: 'refused',
      refusal: error instanceof StoredWalletError ? error.refusal : 'unknown',
    };
  }
}
