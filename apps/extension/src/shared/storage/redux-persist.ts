import { PersistConfig } from 'redux-persist';
import autoMergeLevel2 from 'redux-persist/lib/stateReconciler/autoMergeLevel2';

import type { LocalRootState } from '@app/store';

import { migrations } from './migrations/migrations';
import { storage } from './storage-driver';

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
  version: 3,
  storage,
  serialize: false,
  migrate: migrations,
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
