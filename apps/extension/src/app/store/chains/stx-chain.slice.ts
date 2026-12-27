import { PayloadAction, createSlice } from '@reduxjs/toolkit';

import type { AccountId } from '@leather.io/models';
import { resetWallet } from '@leather.io/state';
import { fingerprintMigration, userAddsWallet } from '@leather.io/state/wallet';

import { assumedZeroFingerprint } from '@shared/utils';

interface StxChainKeyState {
  highestAccountIndex: number;
  currentAccountStacksDescriptor: string;
  /** HACK -- Cat21: this wallet was restored, and no search for its accounts has ended yet. */
  isSearchOpen?: boolean;
}

const initialState: Record<string, StxChainKeyState> = {};

export const stxChainSlice = createSlice({
  name: 'stxChain',
  initialState,

  reducers: {
    createNewAccount(state, action: PayloadAction<{ fingerprint: string; descriptor: string }>) {
      const fingerprint = action.payload.fingerprint;
      if (!state[fingerprint]) {
        state[fingerprint] = {
          highestAccountIndex: 1,
          currentAccountStacksDescriptor: action.payload.descriptor,
        };
      } else {
        state[fingerprint].highestAccountIndex += 1;
        state[fingerprint].currentAccountStacksDescriptor = action.payload.descriptor;
      }
    },

    restoreAccountIndex(state, action: PayloadAction<AccountId>) {
      const fingerprint = action.payload.fingerprint;
      if (!state[fingerprint]) {
        state[fingerprint] = {
          highestAccountIndex: action.payload.accountIndex,
          currentAccountStacksDescriptor: '',
        };
      } else {
        state[fingerprint].highestAccountIndex = action.payload.accountIndex;
      }
    },

    // HACK -- Cat21: see `isSearchOpen`.
    openAccountSearch(state, action: PayloadAction<string>) {
      const fingerprint = action.payload;
      if (!state[fingerprint]) {
        state[fingerprint] = { highestAccountIndex: 0, currentAccountStacksDescriptor: '' };
      }
      state[fingerprint].isSearchOpen = true;
    },

    // HACK -- Cat21: see `isSearchOpen`.
    endAccountSearch(state, action: PayloadAction<string>) {
      delete state[action.payload]?.isSearchOpen;
    },
  },

  extraReducers: builder =>
    builder
      .addCase(resetWallet, () => ({}))

      .addCase(userAddsWallet, (state, action) => {
        const fingerprint = action.payload.wallet.fingerprint;
        if (!state[fingerprint]) {
          state[fingerprint] = {
            highestAccountIndex: 0,
            currentAccountStacksDescriptor: '',
          };
        }
      })

      .addCase(fingerprintMigration, (state, action) => {
        const newFingerprint = action.payload;

        if (state[assumedZeroFingerprint]) {
          state[newFingerprint] = state[assumedZeroFingerprint];
          delete state[assumedZeroFingerprint];
        }
      }),
});
