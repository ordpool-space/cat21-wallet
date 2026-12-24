import { useCallback, useEffect, useState } from 'react';
import { useDispatch, useSelector, useStore } from 'react-redux';

import type { AgentPolicy } from 'ordpool-sdk/core';

import { readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';

import type { RootState } from '@app/store';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { selectCurrentAccount } from '@app/store/software-keys/software-key.selectors';

import {
  selectAgentPolicyForAccount,
  selectIsAgentModeEnabledForAccount,
} from './agent-policy.selectors';
import { clearPolicyForAccount, setPolicyForAccount } from './agent-policy.slice';
import {
  type StoredOrApplying,
  beginTurn,
  checkLimits,
  checkWrittenLimits,
  confirmLimits,
  isLatestTurn,
  isSameLimits,
} from './confirm-limits';
import { agentModeTurnedOff, limitsNotStored } from './limits-not-stored.slice';

/**
 * React hook layer over the agent-policy slice. Consumers:
 *   - apps/extension/src/app/pages/cat21-agent-policy-wizard/
 *     cat21-agent-policy-wizard.tsx (iter 10c, first-run wizard form)
 *   - (future) the settings page entry for editing an existing policy
 *
 * Wallet boundary: each hook resolves the current account from the
 * active slice and stringifies it through `accountIdToSliceKey`, so
 * UI callers never thread accountIds through props.
 */

/**
 * Stringify a `{ fingerprint, accountIndex }` tuple into a stable
 * slice-key. The agent-policy slice keys by string; the wallet's
 * `useCurrentAccountId` returns the rich object. This one-liner is the
 * bridge.
 *
 * Format: `<fingerprint>:<accountIndex>`. The fingerprint is already
 * a stable hex string; the index is a small integer. Joining with `:`
 * is unambiguous (fingerprint has no `:` characters).
 *
 * Spec at `agent-policy.hooks.spec.ts` pins the format so a future
 * change to the keying contract is visible. None of the React hooks
 * below are spec-tested at this level (they need react-testing-library
 * mount); their internals call this helper, so the format guarantees
 * flow through.
 */
export function accountIdToSliceKey(accountId: {
  fingerprint: string;
  accountIndex: number;
}): string {
  return `${accountId.fingerprint}:${accountId.accountIndex}`;
}

/**
 * Read the AgentPolicy for the currently active account. Returns
 * `undefined` if no policy is set (the "agent mode off by default"
 * signal). Re-renders when the active account changes OR when the
 * stored policy for the active account changes.
 */
export function useAgentPolicyForCurrentAccount(): AgentPolicy | 'unreadable' | undefined {
  const currentAccount = useCurrentAccountId();
  const key = accountIdToSliceKey(currentAccount);
  return useSelector((state: RootState) => selectAgentPolicyForAccount(state, key));
}

/**
 * Returns `true` iff the current account has a stored policy with
 * `enabled: true`. Convenient for UI toggles (`Agent mode is ON`).
 */
// HACK -- Cat21: removed `export` (settings-page consumer lands later; wizard uses `useAgentPolicyForCurrentAccount` to detect existing). HARD RULE #5: restore on wire-up.
// @ts-expect-error TS6133 -- HACK keeps declaration alive; remove with the `export` restore.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- HACK companion to the @ts-expect-error above.
function useIsAgentModeEnabledForCurrentAccount(): boolean {
  const currentAccount = useCurrentAccountId();
  const key = accountIdToSliceKey(currentAccount);
  return useSelector((state: RootState) => selectIsAgentModeEnabledForAccount(state, key));
}

/** The slice key of the account that is active now. */
export function useCurrentAgentPolicyAccountKey(): string {
  return accountIdToSliceKey(useCurrentAccountId());
}

/**
 * Stores limits for the account they were edited for, `accountKey`
 * (`accountIdToSliceKey`), and only while that account is the active one. The
 * comparison reads the store at the moment of storing, not the page's last
 * render. Limits have no network: an account has one set of them.
 *
 * @returns false when another account is active; nothing is stored then.
 */
export function useStoreAgentPolicyFor(): (accountKey: string, policy: AgentPolicy) => boolean {
  const store = useStore<RootState>();
  return useCallback(
    (accountKey: string, policy: AgentPolicy) => {
      if (accountIdToSliceKey(selectCurrentAccount(store.getState())) !== accountKey) return false;
      store.dispatch(setPolicyForAccount({ accountId: accountKey, policy }));
      return true;
    },
    [store]
  );
}

/**
 * Saves limits for the account they were edited for (`useStoreAgentPolicyFor`)
 * and ends once they are stored (`confirmLimits`). Every page that changes limits
 * or turns agent mode on or off goes this way. The same limits again
 * after a save storage gave no answer to: it looks first whether they are stored by
 * now, and sets nothing once a later save or look has begun. Any others are set at once.
 */
export function useSaveAgentPolicyFor(): (
  accountKey: string,
  policy: AgentPolicy
) => Promise<StoredOrApplying | 'another-account'> {
  const store = useStore<RootState>();
  const storePolicyFor = useStoreAgentPolicyFor();
  return useCallback(
    async (accountKey: string, policy: AgentPolicy) => {
      const before = selectAgentPolicyForAccount(store.getState(), accountKey);
      const isTurningOff =
        !policy.enabled && before !== undefined && readStoredAgentPolicy(before)?.enabled !== false;
      const { limitsNotStored: notStored, agentPolicy } = store.getState();
      const isAskedAgain =
        notStored[accountKey] === 'not-read' &&
        isSameLimits(policy, agentPolicy.policies[accountKey]);
      if (isAskedAgain) {
        const look = beginTurn(accountKey);
        if ((await checkLimits(store, accountKey, look)).isStored) return 'stored';
        // The form that asked is gone: only a form opened after it begins another turn.
        if (!isLatestTurn(accountKey, look)) return 'limits-not-checked';
        // Signing out ends every try: what is noted for the account is gone then.
        if (!Object.hasOwn(store.getState().limitsNotStored, accountKey)) {
          return 'limits-not-checked';
        }
      }
      if (!storePolicyFor(accountKey, policy)) return 'another-account';
      const turn = beginTurn(accountKey);
      const isKeptOff = Object.hasOwn(store.getState().agentModeTurnedOff, accountKey);
      if (isTurningOff || (isKeptOff && !policy.enabled)) {
        store.dispatch(agentModeTurnedOff({ accountId: accountKey, policy }));
      }
      store.dispatch(limitsNotStored({ accountId: accountKey, known: 'not-read' }));
      return confirmLimits(store, accountKey, { limits: policy, isTurningOff, turn });
    },
    [store, storePolicyFor]
  );
}

/**
 * For a page that shows the limits of `accountKey`: while they are being saved, or are
 * not known to be stored, storage is read first. `readAgain` is for a storage that gave
 * no answer.
 */
export function useReadLimitsFirst(accountKey: string): {
  reading: 'done' | 'reading' | 'not-read';
  readAgain(): Promise<void>;
} {
  const store = useStore<RootState>();
  const [reading, setReading] = useState<'done' | 'reading' | 'not-read'>(() =>
    Object.hasOwn(store.getState().limitsNotStored, accountKey) ? 'reading' : 'done'
  );
  const readAgain = useCallback(async () => {
    setReading('reading');
    const look = beginTurn(accountKey);
    const { known } = await checkWrittenLimits(store, accountKey, look);
    if (!isLatestTurn(accountKey, look)) return;
    setReading(known === 'not-read' ? 'not-read' : 'done');
  }, [store, accountKey]);
  useEffect(() => {
    if (Object.hasOwn(store.getState().limitsNotStored, accountKey)) void readAgain();
  }, [store, accountKey, readAgain]);
  return { reading, readAgain };
}

/**
 * Returns a stable clearer that removes the current account's policy
 * (and its rolling spentToday total). Used by the "Turn off agent mode
 * for this account" affordance in the settings page.
 */
// HACK -- Cat21: removed `export` (settings-page "Turn off" consumer lands later). HARD RULE #5: restore on wire-up.
// @ts-expect-error TS6133 -- HACK keeps declaration alive; remove with the `export` restore.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- HACK companion to the @ts-expect-error above.
function useClearAgentPolicyForCurrentAccount(): () => void {
  const dispatch = useDispatch();
  const currentAccount = useCurrentAccountId();
  return useCallback(() => {
    const key = accountIdToSliceKey(currentAccount);
    dispatch(clearPolicyForAccount({ accountId: key }));
  }, [dispatch, currentAccount]);
}
