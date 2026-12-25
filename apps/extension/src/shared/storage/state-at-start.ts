/**
 * How a window takes over what is stored: read, brought to the layout of today, handed to
 * redux-persist. redux-persist takes a failure of either step for "nothing is stored" and
 * goes on with the empty state. So here neither step ever answers with a failure: the
 * window's start ends as failed or damaged (`endStart`), the store stays without a state,
 * and the person sees a page that says so (`stored-state.tsx`).
 */
import {
  type PersistConfig,
  type PersistMigrate,
  type PersistedState,
  getStoredState,
} from 'redux-persist';

import { logger } from '@shared/logger';

import { migrations } from './migrations/migrations';
import { wasWalletRead } from './storage-driver';
import {
  DamagedWalletError,
  READ_LIMIT_MS,
  StoredWalletError,
  endStart,
  holdsWallet,
} from './wallet-of-window';

/** Only the kind: the message of an error can quote what is stored. */
function kindOf(error: unknown) {
  if (error instanceof StoredWalletError) return error.refusal;
  return error instanceof Error ? error.name : typeof error;
}

function onlyWhenDone<T>(step: () => Promise<T>): Promise<T> {
  return new Promise(resolve => {
    step().then(resolve, (error: unknown) => {
      logger.error('The stored state was not taken over', { error: kindOf(error) });
      endStart(error instanceof DamagedWalletError ? 'damaged' : 'failed');
    });
  });
}

async function withinLimit<T>(step: Promise<T>): Promise<T> {
  const timeUp = Promise.withResolvers<never>();
  const timer = setTimeout(() => timeUp.reject(new StoredWalletError('silent')), READ_LIMIT_MS);
  try {
    return await Promise.race([step, timeUp.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/** The read has its limit in `openStoredWallet`. The migrations look at what they get. */
export function readAtStart<S>(config: PersistConfig<S>) {
  return onlyWhenDone(() => getStoredState(config) as Promise<PersistedState>);
}

/**
 * What a migration leaves has to hold a wallet when what was read holds one. That also stops
 * a stored value redux-persist takes for "nothing is stored", as it does with every falsy one.
 */
export function migratedAtStart(...[state, version]: Parameters<PersistMigrate>) {
  return onlyWhenDone(async () => {
    const migrated = await withinLimit(migrations(state, version));
    // The store takes over no slice of an older layout, so a wallet left in one is not shown.
    const taken = { ...migrated, keys: undefined, ledger: undefined };
    if (wasWalletRead() && !holdsWallet(taken)) throw new StoredWalletError('unreadable');
    return migrated;
  });
}
