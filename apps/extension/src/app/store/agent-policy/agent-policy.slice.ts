import { PayloadAction, createSlice } from '@reduxjs/toolkit';
import type { AgentPolicy } from 'ordpool-sdk/core';

/**
 * Per-account CAT-21 agent-policy state.
 *
 * Path 3 (YOLO / agent mode, see `/Work/ordpool/cat21-wallet/CLAUDE.md`)
 * delegates high-frequency cat trading to an MCP-host bridge. The bridge
 * calls into the wallet's typed Cat21 RPC methods; the wallet evaluates
 * the user-configured `AgentPolicy` and either signs silently (allowed)
 * or refuses with a typed denial (blocked). Each account holds its own
 * policy so a single wallet can have one strict account, one permissive
 * account, etc.
 *
 * The limits that count live in a key of their own, which only the service
 * worker writes (`background/cat21/agent-limits.ts`), and the daily spend in the
 * service worker's spend ledger (`background/cat21/spend-ledger.ts`), not in this
 * slice. Nothing writes here. Both read it once: the limits stored here move to
 * their key, and the ledger carries a `spentToday` of today over when it starts.
 * The slice stays in the store and on redux-persist's list, so that what an
 * account has here is still there when they read it.
 *
 * Policy is OPT-IN: an account without limits has agent mode disabled.
 */
// HACK -- Cat21: removed `export` keyword (consumed by iter 11 wizard UI + future settings page). HARD RULE #5: restore on wire-up.
interface AgentPolicyState {
  /**
   * `accountId` → `AgentPolicy`. The accountId is the wallet-side string
   * the keychain hands us; we don't try to interpret it.
   */
  policies: Record<string, AgentPolicy>;
  /**
   * `accountId` → { sats spent, the day-key they belong to }: the stored
   * total the spend ledger carries over once when it starts. Nothing writes
   * it; `clearPolicyForAccount` drops an account's entry.
   */
  spentToday: Record<string, { sats: number; dayKey: string }>;
}

const initialState: AgentPolicyState = {
  policies: {},
  spentToday: {},
};

export const agentPolicySlice = createSlice({
  name: 'agentPolicy',
  initialState,
  reducers: {
    /**
     * Set (or replace) the policy for one account. Called by the
     * first-run wizard on commit and by the settings page on edit.
     */
    setPolicyForAccount(state, action: PayloadAction<{ accountId: string; policy: AgentPolicy }>) {
      const { accountId, policy } = action.payload;
      state.policies[accountId] = policy;
    },

    /**
     * Remove an account's policy. Used when a user "turns off agent mode
     * for this account", distinct from setting `enabled: false` because
     * it tears down the whole policy struct rather than leaving stale
     * caps lying around for a future re-enable.
     */
    clearPolicyForAccount(state, action: PayloadAction<{ accountId: string }>) {
      delete state.policies[action.payload.accountId];
      delete state.spentToday[action.payload.accountId];
    },
  },
});

// `setPolicyForAccount` + `clearPolicyForAccount` reach the wizard
// hooks via the normal import graph, no @knipignore needed.
export const { setPolicyForAccount, clearPolicyForAccount } = agentPolicySlice.actions;
