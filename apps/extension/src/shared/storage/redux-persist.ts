import { PersistConfig } from 'redux-persist';
import autoMergeLevel2 from 'redux-persist/lib/stateReconciler/autoMergeLevel2';

import type { LocalRootState } from '@app/store';

/* HACK -- Cat21: see `getStoredState` and `migrate` below. Upstream:
import { migrations } from './migrations/migrations';
*/
import { migratedAtStart, readAtStart } from './state-at-start';
import { storage } from './storage-driver';
import { STATE_VERSION } from './wallet-of-window';

/* HACK -- Cat21: the service worker removes the wallet a window names, see
   `goes-with-wallet.ts`. Upstream:
export async function clearChromeStorage(): Promise<void> {
  return new Promise(resolve => chrome.storage.local.clear(resolve));
}
*/

interface HiddenUntypeDeserializeOption {
  deserialize?: boolean;
}
export const persistConfig: PersistConfig<LocalRootState> & HiddenUntypeDeserializeOption = {
  key: 'root',
  stateReconciler: autoMergeLevel2,
  /* HACK -- Cat21: also what a stored state is told by, see `wallet-of-window.ts`. Upstream:
  version: 3,
  */
  version: STATE_VERSION,
  storage,
  serialize: false,
  /* HACK -- Cat21: a state that could not be read or migrated is not an empty one, see
     `state-at-start.ts`. redux-persist itself would go on without a state after its
     `timeout`, so it has none. Upstream:
  migrate: migrations,
  */
  timeout: 0,
  getStoredState: readAtStart,
  migrate: migratedAtStart,
  deserialize: false,
  whitelist: [
    'active',
    'analytics',
    'chains',
    'softwareKeys',
    'appPermissions',
    'networks',
    'settings',
    'wallets',
    'keychains',
    'manageTokens',
    // HACK -- Cat21 (audit H2): persist the agent-policy slice
    // across MV3 service-worker suspend. Without this, `spentToday`
    // resets to `{}` on every wake, neutralising the daily-cap gate
    // (an agent could blow through the daily cap by triggering
    // worker idle).
    'agentPolicy',
  ],
};

/** HACK -- Cat21: the part of the state redux-persist stores, as it stores it. */
export function storedPartOf(state: Record<string, unknown>) {
  const names = [...(persistConfig.whitelist ?? []), '_persist'];
  return Object.fromEntries(
    names.filter(name => state[name] !== undefined).map(name => [name, state[name]])
  );
}
