import { logger } from '@shared/logger';

import type { Beside } from './wallet-of-window';

/**
 * What the wallet keeps beside the stored one, for every window and the service worker. No copy
 * is made and no note is written here, so nothing is ever refused for them.
 */
export const besideStoredWallet: Beside = {
  beforeStoring: () => Promise.resolve({}),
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
