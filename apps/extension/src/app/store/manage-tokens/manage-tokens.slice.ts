import { useSelector } from 'react-redux';

import { createEntityAdapter, createSelector, createSlice } from '@reduxjs/toolkit';

import { resetWallet } from '@leather.io/state';

import type { RootState } from '..';

/* HACK -- Cat21: stored token choices stay readable, no screen changes them. */

interface TokenUserSetting {
  id: string;
  enabled: boolean;
}

const manageTokensAdapter = createEntityAdapter<TokenUserSetting>();

export const manageTokensSlice = createSlice({
  name: 'manageTokens',
  initialState: manageTokensAdapter.getInitialState(),
  reducers: {
    removeAllTokens(state) {
      manageTokensAdapter.removeAll(state);
    },
  },
  extraReducers: builder =>
    builder.addCase(resetWallet, state => {
      manageTokensAdapter.removeAll(state);
    }),
});

const selectors = manageTokensAdapter.getSelectors();

export function selectTokenState(state: RootState) {
  return state.manageTokens;
}

const selectAllTokens = createSelector(selectTokenState, selectors.selectAll);

export function useUserAllTokens() {
  return useSelector(selectAllTokens);
}
