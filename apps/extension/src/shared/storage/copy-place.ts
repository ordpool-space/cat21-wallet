import { logger } from '@shared/logger';

import type { compareAtStart } from './compare-stored-wallet';
import { type CopyRecord, idOfCopied, walletCopy } from './wallet-copy';
import type { GoneWallets } from './wallet-notes';

type CopyPlace = Parameters<typeof compareAtStart>[0]['copy'];

export interface FoundCopy {
  place: CopyPlace;
  wallet: CopyRecord['wallet'];
}

/** A database that fails says as little as one that does not answer. */
export async function readCopy(until: AbortSignal): Promise<FoundCopy> {
  try {
    const found = await walletCopy.read(until);
    switch (found.is) {
      case 'none':
        return { place: { is: 'none', gone: [] }, wallet: null };
      case 'newer':
        return { place: found, wallet: null };
      case 'unreadable':
        return { place: { is: 'unreadable', id: found.id }, wallet: null };
      default: {
        const { wallet, gone } = found.record;
        const id = wallet && idOfCopied(wallet);
        if (id === null) return { place: { is: 'none', gone }, wallet: null };
        return { place: { is: 'wallet', id, gone }, wallet };
      }
    }
  } catch (error) {
    logger.error('The second copy of the wallet could not be read', { error: String(error) });
    return { place: { is: 'silent' }, wallet: null };
  }
}

/** Takes out what `copy` was found to hold, and only that. Answers whether it is surely gone. */
export async function emptyCopy(copy: CopyPlace, gone: GoneWallets, until: AbortSignal) {
  const id = 'id' in copy ? copy.id : null;
  try {
    const mayTake = {
      wallets: id === null ? [] : [id],
      isUnreadableToo: copy.is === 'unreadable',
    };
    await walletCopy.empty(gone, mayTake, until);
    return true;
  } catch (error) {
    // The next start tries it again.
    logger.error('The copy of a removed wallet is still there', { error: String(error) });
    return false;
  }
}
