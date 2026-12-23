import { PersistConfig } from 'redux-persist';
import autoMergeLevel2 from 'redux-persist/lib/stateReconciler/autoMergeLevel2';

import type { LocalRootState } from '@app/store';

import { migrations } from './migrations/migrations';
// HACK -- Cat21: see clearChromeStorage.
import { SPEND_LEDGER_KEY } from './spend-ledger-key';
import { storage } from './storage-driver';

export async function clearChromeStorage(): Promise<void> {
  /* HACK -- Cat21: sign-out keeps the agent's spend ledger; a cleared total
     would let the same seed, imported again the same day, start its daily cap
     at zero. Upstream:
  return new Promise(resolve => chrome.storage.local.clear(resolve));
  */
  // Removes every other key and never writes the ledger, so a booking the
  // service worker makes meanwhile stays as it is.
  async function removeOthers() {
    const all = await chrome.storage.local.get(null);
    const others = Object.keys(all).filter(key => key !== SPEND_LEDGER_KEY);
    if (others.length > 0) await chrome.storage.local.remove(others);
  }
  // The wallet itself goes at once, by name, so it is gone also when the page
  // closes before the other keys are read.
  await Promise.all([
    chrome.storage.local.remove([`persist:${persistConfig.key}`]),
    removeOthers(),
  ]);
}

interface HiddenUntypeDeserializeOption {
  deserialize?: boolean;
}
export const persistConfig: PersistConfig<LocalRootState> & HiddenUntypeDeserializeOption = {
  key: 'root',
  stateReconciler: autoMergeLevel2,
  // HACK -- Cat21: 4 is the network selection (migrate-3-4). Upstream:
  // version: 3,
  version: 4,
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
