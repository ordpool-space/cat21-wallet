import { useDispatch, useSelector } from 'react-redux';

import { devToolsEnhancer } from '@redux-devtools/remote';
import {
  Action,
  ThunkAction,
  Tuple,
  type UnknownAction,
  combineReducers,
  configureStore,
} from '@reduxjs/toolkit';
import {
  FLUSH,
  PAUSE,
  PERSIST,
  PURGE,
  type PersistedState,
  REGISTER,
  REHYDRATE,
  persistReducer,
  persistStore,
} from 'redux-persist';
import { PersistPartial } from 'redux-persist/es/persistReducer';

import { resetWallet } from '@leather.io/state';
import { keychainSlice } from '@leather.io/state/keychains';
import { walletSlice } from '@leather.io/state/wallet';

import { persistConfig } from '@shared/storage/redux-persist';
// HACK -- Cat21: see `persistor`.
import { endStart } from '@shared/storage/wallet-of-window';

// HACK -- Cat21: see `persistor`.
import { matchLocalStorageToWallet } from '@app/common/store-utils';

import { activeSlice } from './active/active.slice';
import { agentPolicySlice } from './agent-policy/agent-policy.slice';
import {
  agentModeTurnedOffSlice,
  limitsNotStoredSlice,
} from './agent-policy/limits-not-stored.slice';
import { appPermissionsSlice } from './app-permissions/app-permissions.slice';
import { stxChainSlice } from './chains/stx-chain.slice';
import { inMemoryKeySlice } from './in-memory-key/in-memory-key.slice';
import { manageTokensSlice } from './manage-tokens/manage-tokens.slice';
import { networksSlice } from './networks/networks.slice';
import { settingsSlice } from './settings/settings.slice';
import { keySlice } from './software-keys/software-key.slice';
import { submittedTransactionsSlice } from './submitted-transactions/submitted-transactions.slice';
import { uiSlice } from './ui/ui.slice';
import { broadcastActionTypeToOtherFramesMiddleware } from './utils/broadcast-action-types';

export interface LocalRootState {
  active: ReturnType<typeof activeSlice.reducer>;
  agentPolicy: ReturnType<typeof agentPolicySlice.reducer>;
  limitsNotStored: ReturnType<typeof limitsNotStoredSlice.reducer>;
  agentModeTurnedOff: ReturnType<typeof agentModeTurnedOffSlice.reducer>;
  appPermissions: ReturnType<typeof appPermissionsSlice.reducer>;
  chains: {
    stx: ReturnType<typeof stxChainSlice.reducer>;
  };
  keychains: ReturnType<typeof keychainSlice.reducer>;
  wallets: ReturnType<typeof walletSlice.reducer>;
  inMemoryKeys: ReturnType<typeof inMemoryKeySlice.reducer>;
  softwareKeys: ReturnType<typeof keySlice.reducer>;
  networks: ReturnType<typeof networksSlice.reducer>;
  submittedTransactions: ReturnType<typeof submittedTransactionsSlice.reducer>;
  settings: ReturnType<typeof settingsSlice.reducer>;
  manageTokens: ReturnType<typeof manageTokensSlice.reducer>;
  ui: ReturnType<typeof uiSlice.reducer>;
}

export type RootState = LocalRootState & PersistedState;

const appReducer = combineReducers({
  active: activeSlice.reducer,
  agentPolicy: agentPolicySlice.reducer,
  limitsNotStored: limitsNotStoredSlice.reducer,
  agentModeTurnedOff: agentModeTurnedOffSlice.reducer,
  appPermissions: appPermissionsSlice.reducer,
  chains: combineReducers({
    stx: stxChainSlice.reducer,
  }),
  keychains: keychainSlice.reducer,
  wallets: walletSlice.reducer,
  inMemoryKeys: inMemoryKeySlice.reducer,
  softwareKeys: keySlice.reducer,
  networks: networksSlice.reducer,
  submittedTransactions: submittedTransactionsSlice.reducer,
  settings: settingsSlice.reducer,
  manageTokens: manageTokensSlice.reducer,
  ui: uiSlice.reducer,
});

function rootReducer(state: LocalRootState | undefined, action: Action) {
  if (action.type === resetWallet.type) return appReducer(undefined, action);
  return appReducer(state, action);
}

/** HACK -- Cat21: the state these actions lead to, for a wallet that is stored before it is shown. */
export function stateAfter(state: RootState, actions: Action[]) {
  const { _persist, ...shown } = state;
  return { ...actions.reduce<LocalRootState>(rootReducer, shown), _persist };
}

const persistedReducer = persistReducer(persistConfig, rootReducer);

export const store = configureStore({
  reducer: persistedReducer,
  middleware: getDefaultMiddleware =>
    getDefaultMiddleware({
      serializableCheck: {
        ignoredActions: [FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER],
      },
    }).concat(new Tuple(broadcastActionTypeToOtherFramesMiddleware)),
  enhancers: getDefaultEnhancers =>
    getDefaultEnhancers().concat(
      process.env.WALLET_ENVIRONMENT === 'development'
        ? [
            devToolsEnhancer({
              hostname: 'localhost',
              port: 8000,
              realtime: true,
              suppressConnectErrors: false,
            }),
          ]
        : []
    ),
});

/* HACK -- Cat21: once the stored state is taken over the window may write it, and it is known
   whose the local storage is. Upstream:
export const persistor = persistStore(store);
*/
export const persistor = persistStore(store, null, () => {
  endStart('loaded');
  matchLocalStorageToWallet();
});

export type AppThunk<ReturnType = void> = ThunkAction<
  Promise<ReturnType> | ReturnType,
  RootState,
  unknown,
  UnknownAction
>;

type AppDispatch = typeof store.dispatch & ((action: AppThunk<Promise<void>>) => void);

export const useAppDispatch: () => AppDispatch = useDispatch;

function selectHasRehydrated(state: RootState & PersistPartial) {
  return state._persist.rehydrated;
}

export function useHasStateRehydrated() {
  return useSelector(selectHasRehydrated);
}
