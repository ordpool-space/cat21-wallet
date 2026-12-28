import { PayloadAction, createSlice } from '@reduxjs/toolkit';

import { UserSelectedTheme } from '@app/common/theme-provider';

interface InitialState {
  userSelectedTheme: UserSelectedTheme;
  dismissedMessages: string[];
  dismissedPromoIndexes: number[];
  isPrivateMode?: boolean;
  isNotificationsEnabled?: boolean;
  bypassInscriptionChecks?: boolean;
  discardedInscriptions: string[];
  networkBadgeAlwaysOn?: boolean;
}

const initialState: InitialState = {
  userSelectedTheme: 'system',
  dismissedMessages: [],
  dismissedPromoIndexes: [],
  discardedInscriptions: [],
  /* HACK -- Cat21: off until a person turns them on, so the transaction monitor names no address
     to a server before that. Upstream:
  isNotificationsEnabled: true,
  */
  isNotificationsEnabled: false,
};

export const settingsSlice = createSlice({
  name: 'settings',
  initialState,
  reducers: {
    setUserSelectedTheme(state, action: PayloadAction<UserSelectedTheme>) {
      state.userSelectedTheme = action.payload;
    },
    messageDismissed(state, action: PayloadAction<string>) {
      if (!Array.isArray(state.dismissedMessages)) state.dismissedMessages = [];
      state.dismissedMessages = [...state.dismissedMessages, action.payload];
    },
    resetMessages(state) {
      state.dismissedMessages = [];
    },
    togglePrivateMode(state) {
      state.isPrivateMode = !state.isPrivateMode;
    },
    toggleNotificationsEnabled(state) {
      state.isNotificationsEnabled = !state.isNotificationsEnabled;
    },
    toggleNetworkBadgeAlwaysOn(state) {
      state.networkBadgeAlwaysOn = !state.networkBadgeAlwaysOn;
    },
  },
});
