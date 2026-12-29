import { useSelector } from 'react-redux';

import { createSelector } from '@reduxjs/toolkit';

import { keychainAdapter } from '@leather.io/state/keychains';

import { RootState } from '..';

/* HACK -- Cat21: no hook gives the descriptors of the Stacks keys. */

function selectKeychainsSlice(state: RootState) {
  return state.keychains;
}

const keychainSelectors = keychainAdapter.getSelectors(selectKeychainsSlice);

const selectAllKeychains = keychainSelectors.selectAll;

export const selectBitcoinKeychains = createSelector([selectAllKeychains], keychains =>
  keychains.filter(keychain => keychain.chain === 'bitcoin')
);

const selectBitcoinKeychainDescriptors = createSelector([selectBitcoinKeychains], keychains =>
  keychains.map(keychain => keychain.descriptor)
);

export const selectStacksKeychains = createSelector([selectAllKeychains], keychains =>
  keychains.filter(keychain => keychain.chain === 'stacks')
);

/** @knipignore -- HACK Cat21: consumer wiring lands later; retain export. */
export function useBitcoinKeychainDescriptors() {
  return useSelector(selectBitcoinKeychainDescriptors);
}
