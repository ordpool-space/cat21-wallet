import { logger } from '@shared/logger';
import { wasLastStateStored } from '@shared/storage/storage-driver';
import { within } from '@shared/storage/within';

import { persistor } from '@app/store';

/** How long the write may take. */
const WRITE_LIMIT_MS = 5_000;

/**
 * Whether what this window has changed is stored. redux-persist says nothing of a refused
 * write, so a page asks here before it tells of a success.
 */
export async function isOwnStateStored(): Promise<boolean> {
  try {
    await within(WRITE_LIMIT_MS, 'saving the state', persistor.flush());
    return wasLastStateStored();
  } catch (error) {
    logger.error('Saving the state', { error: String(error) });
    return false;
  }
}
