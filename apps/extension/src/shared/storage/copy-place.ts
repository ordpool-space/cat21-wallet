import { logger } from '@shared/logger';

import type { compareAtStart } from './compare-stored-wallet';
import { type CopyRecord, copiedWalletOf, idOfCopied, walletCopy } from './wallet-copy';
import type { GoneWallets } from './wallet-notes';

type CopyPlace = Parameters<typeof compareAtStart>[0]['copy'];

export interface FoundCopy {
  place: CopyPlace;
  wallet: CopyRecord['wallet'];
  /** All that lies there, to put it aside. */
  content: unknown;
}

/** A database that fails says as little as one that does not answer. */
export async function readCopy(until: AbortSignal): Promise<FoundCopy> {
  try {
    const found = await walletCopy.read(until);
    switch (found.is) {
      case 'none':
        return { place: { is: 'none', gone: [] }, wallet: null, content: null };
      case 'newer':
        return { place: found, wallet: null, content: null };
      case 'unreadable': {
        const { id, pieces, record, content } = found;
        const wallet = record?.wallet ?? null;
        const place = { is: found.is, id, pieces, listed: record?.gone ?? [] };
        return { place: { ...place, canComeBack: wallet !== null }, wallet, content };
      }
      default: {
        const { wallet, gone } = found.record;
        const content = found.record;
        const id = wallet && idOfCopied(wallet);
        if (id === null) return { place: { is: 'none', gone }, wallet: null, content };
        return { place: { is: 'wallet', id, gone }, wallet, content };
      }
    }
  } catch (error) {
    logger.error('The second copy of the wallet could not be read', { error: String(error) });
    return { place: { is: 'silent' }, wallet: null, content: null };
  }
}

/** What `copy` was found to hold, and only that. */
function only(copy: CopyPlace) {
  const id = 'id' in copy ? copy.id : null;
  return { wallets: id === null ? [] : [id], isUnreadableToo: copy.is === 'unreadable' };
}

/**
 * Makes the copy of the wallet in `root`, over what `copy` was found to hold. Answers whether it
 * is surely there. A state without a Secret Key, or of an older layout, has no copy.
 */
export async function makeCopy(
  root: unknown,
  { copy, gone, until }: { copy: CopyPlace; gone: GoneWallets; until: AbortSignal }
) {
  const wallet = copiedWalletOf(root);
  if (wallet === null) return false;
  try {
    await walletCopy.write({ version: 1, wallet, gone }, only(copy), until);
    return true;
  } catch (error) {
    // The next start tries it again.
    logger.error('The copy of the wallet was not made', { error: String(error) });
    return false;
  }
}

/** Takes out what `copy` was found to hold. Answers whether it is surely gone. */
export async function emptyCopy(copy: CopyPlace, gone: GoneWallets, until: AbortSignal) {
  try {
    await walletCopy.empty(gone, only(copy), until);
    return true;
  } catch (error) {
    // The next start tries it again.
    logger.error('The copy of a removed wallet is still there', { error: String(error) });
    return false;
  }
}
