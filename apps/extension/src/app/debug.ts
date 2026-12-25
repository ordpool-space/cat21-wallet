import * as reduxPersist from 'redux-persist';

import { HIRO_API_BASE_URL_MAINNET } from '@leather.io/models';
import { getHiroApiRateLimiter } from '@leather.io/query';

import { logger } from '@shared/logger';
import { getLogsFromBrowserStorage } from '@shared/logger-storage';
// HACK -- Cat21: clearChromeStorage keeps the agent's spend ledger.
import { clearChromeStorage } from '@shared/storage/goes-with-wallet';
import { persistConfig } from '@shared/storage/redux-persist';
import { walletIdOf } from '@shared/storage/wallet-of-window';

import { queryClient } from './common/persistence';
import { store } from './store';
import { stxChainSlice } from './store/chains/stx-chain.slice';
import { settingsSlice } from './store/settings/settings.slice';
import { submittedTransactionsActions } from './store/submitted-transactions/submitted-transactions.actions';

const debug = {
  printDiagnosticInfo() {
    // eslint-disable-next-line no-console
    void getLogsFromBrowserStorage().then(logs => console.log(JSON.stringify(logs)));
  },
  logStore() {
    return store.getState();
  },
  logHiroLimiter(url = HIRO_API_BASE_URL_MAINNET) {
    const limiter = getHiroApiRateLimiter(url);

    return {
      size: limiter.size,
      pending: limiter.pending,
      limiter,
    };
  },
  getPersistedStore() {
    return reduxPersist.getStoredState(persistConfig);
  },
  logPersistedStore() {
    // eslint-disable-next-line no-console
    void reduxPersist.getStoredState(persistConfig).then(state => console.log(state));
  },
  setHighestAccountIndex(fingerprint: string, accountIndex: number) {
    logger.info(`Highest account index set to ${accountIndex}`);
    store.dispatch(stxChainSlice.actions.restoreAccountIndex({ fingerprint, accountIndex }));
  },
  resetMessages() {
    store.dispatch(settingsSlice.actions.resetMessages());
  },
  clearSubmittedTransactions() {
    store.dispatch(submittedTransactionsActions.clearSubmittedTransactions());
  },
  clearReactQueryCache() {
    queryClient.clear();
  },
  clearChromeStorage() {
    /* HACK -- Cat21: keeps the agent's spend ledger, as sign-out does. Upstream:
    void chrome.storage.local.clear();
    */
    void clearChromeStorage(walletIdOf(store.getState()));
    void chrome.storage.session.clear();
  },
  /* HACK -- Cat21: turns notifications off and keeps them off for the life of
     this page, a sign-in's `resetWallet` (defaults, notifications on)
     included. A store subscriber runs right after each dispatch, before React
     renders, so the transaction monitor never receives the addresses. The e2e
     onboarding screens call it; a test of the monitor turns notifications on
     in a fresh page. */
  keepNotificationsOff() {
    function off() {
      if (store.getState().settings.isNotificationsEnabled) {
        store.dispatch(settingsSlice.actions.toggleNotificationsEnabled());
      }
    }
    off();
    store.subscribe(off);
  },
};

declare global {
  interface Window {
    debug: typeof debug;
  }
}
export function setDebugOnGlobal() {
  window.debug = debug;
}
