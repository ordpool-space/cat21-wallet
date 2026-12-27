import { logger } from '@shared/logger';

import { WALLET_NOTES_KEY, storedNotes } from './wallet-notes';
import type { Beside } from './wallet-of-window';

/**
 * What the wallet keeps beside the stored one, for every window and the service worker. No copy
 * is made here, so nothing is ever refused for one.
 */
export const besideStoredWallet: Beside = {
  async beforeStoring() {
    const notes = await storedNotes();
    if (!notes?.isEmptyOnPurpose) return {};
    return { [WALLET_NOTES_KEY]: { ...notes, isEmptyOnPurpose: false } };
  },
  afterStoring: () => Promise.resolve(),
  notStored: () => Promise.resolve(),
  beforeRemoval: () => Promise.resolve(),
  afterRemoval: () => Promise.resolve(),
  notRemoved: () => Promise.resolve(),
  whenNotDone(cause) {
    logger.error('What lies beside the wallet was not brought up to date', {
      error: String(cause),
    });
  },
};
