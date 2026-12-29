import { useSelector } from 'react-redux';

import { walletAdapter } from '@leather.io/state/wallet';

import type { RootState } from '..';

/* HACK -- Cat21: useWalletEntities is read only by a file knip ignores. */

function selectWalletsState(state: RootState) {
  return state.wallets;
}

const walletSelectors = walletAdapter.getSelectors<RootState>(selectWalletsState);

export const selectWalletEntities = walletSelectors.selectEntities;
/** @knipignore */
export const selectAllWallets = walletSelectors.selectAll;

/** @knipignore -- HACK Cat21: consumer file is knip-ignored, retain export for typecheck. */
export function useWalletEntities() {
  return useSelector(selectWalletEntities);
}
