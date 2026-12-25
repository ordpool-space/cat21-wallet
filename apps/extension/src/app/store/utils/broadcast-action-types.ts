import { type Middleware, type MiddlewareAPI, isAction } from '@reduxjs/toolkit';

import { resetWallet } from '@leather.io/state';

// HACK -- Cat21: see walletNamedBy and oldWindow below.
import { oldWindow, walletIdOf } from '@shared/storage/wallet-of-window';

import { inMemoryKeySlice } from '../in-memory-key/in-memory-key.slice';

/**
 * HACK -- Cat21: the other windows close with the wallet that is locked or removed, so these two
 * name the one this window shows until then (`close-with-wallet.ts`).
 */
function walletNamedBy(type: string, state: unknown) {
  const isNamed = type === resetWallet.type || type === inMemoryKeySlice.actions.lockWallet.type;
  return isNamed ? { walletId: walletIdOf(state) } : {};
}

/* HACK -- Cat21: see walletNamedBy. Upstream:
export function broadcastActionTypeToOtherFramesMiddleware(): ReturnType<Middleware> {
*/
export function broadcastActionTypeToOtherFramesMiddleware(
  api: MiddlewareAPI
): ReturnType<Middleware> {
  return function (next) {
    return function (action) {
      /* HACK -- Cat21: see walletNamedBy, and what happens to a wallet that is not the stored
         one is no other window's. Upstream:
      if (isAction(action)) void chrome.runtime.sendMessage({ method: action.type });
      */
      if (isAction(action) && oldWindow() === null) {
        void chrome.runtime.sendMessage({
          method: action.type,
          ...walletNamedBy(action.type, api.getState()),
        });
      }
      return next(action);
    };
  };
}
