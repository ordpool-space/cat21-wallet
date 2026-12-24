import { type PayloadAction, createSlice } from '@reduxjs/toolkit';
import type { AgentPolicy } from 'ordpool-sdk/core';

/**
 * What storage holds for an account: its limits, none, an entry an agent call cannot
 * read, or `not-read` while a save is under way or when storage gave no answer.
 */
export type KnownLimits = AgentPolicy | 'none' | 'unreadable' | 'not-read';

const initialState: Record<string, KnownLimits> = {};

/**
 * The accounts whose limits in `agentPolicy` are not known to be stored, each with
 * what the last read of storage found. For them the wallet goes by that, not by
 * `agentPolicy`. It lives in this page only and is not on the list of what is stored.
 */
export const limitsNotStoredSlice = createSlice({
  name: 'limitsNotStored',
  initialState,
  reducers: {
    limitsNotStored(state, { payload }: PayloadAction<{ accountId: string; known: KnownLimits }>) {
      state[payload.accountId] = payload.known;
    },
    limitsStored(state, { payload }: PayloadAction<{ accountId: string }>) {
      delete state[payload.accountId];
    },
  },
});

export const { limitsNotStored, limitsStored } = limitsNotStoredSlice.actions;

const turnedOff: Record<string, AgentPolicy> = {};

/**
 * The accounts whose person has turned agent mode off in this page, each with the
 * limits it was turned off with. Until a save that turns it on again is known to be
 * stored, this page keeps agent mode off for them. Not on the list of what is stored.
 */
export const agentModeTurnedOffSlice = createSlice({
  name: 'agentModeTurnedOff',
  initialState: turnedOff,
  reducers: {
    agentModeTurnedOff(
      state,
      { payload }: PayloadAction<{ accountId: string; policy: AgentPolicy }>
    ) {
      state[payload.accountId] = payload.policy;
    },
    agentModeTurnedOn(state, { payload }: PayloadAction<{ accountId: string }>) {
      delete state[payload.accountId];
    },
  },
});

export const { agentModeTurnedOff, agentModeTurnedOn } = agentModeTurnedOffSlice.actions;
