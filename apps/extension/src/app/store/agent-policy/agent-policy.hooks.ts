import { useCallback } from 'react';
import { useStore } from 'react-redux';

import type { AgentPolicy } from 'ordpool-sdk/core';

import { askToSaveLimits, askToTurnAgentModeOff } from '@shared/cat21-limits-messages';
import type { AccountLimits, SavedLimits } from '@shared/cat21/agent-limits';
import { logger } from '@shared/logger';
import {
  READ_LIMIT_MS,
  StoredWalletError,
  assertOwnWallet,
} from '@shared/storage/wallet-of-window';
import { within } from '@shared/storage/within';

import type { RootState } from '@app/store';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { selectCurrentAccount } from '@app/store/software-keys/software-key.selectors';

import { connectForLimits } from './use-agent-limits';

/**
 * React hook layer over the spending limits, for
 * apps/extension/src/app/pages/cat21-agent-policy-wizard/. The service worker
 * keeps the limits (`background/cat21/agent-limits.ts`); `useAgentLimits`
 * reads them.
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

/** The slice key of the account that is active now. */
export function useCurrentAgentPolicyAccountKey(): string {
  return accountIdToSliceKey(useCurrentAccountId());
}

/** Turns agent mode off for `accountKey`, also while its limits cannot be read. */
export async function turnAgentModeOff(accountKey: string): Promise<SavedLimits> {
  try {
    return await askToTurnAgentModeOff(connectForLimits, accountKey);
  } catch (error) {
    logger.error('Turning agent mode off', error);
    return { outcome: 'agent-mode-not-checked' };
  }
}

/**
 * Limits are saved while the window's wallet is the stored one. When the storage does not
 * say, agent mode is turned off all the same, and nothing else is saved.
 */
async function assertMaySave(policy: AgentPolicy): Promise<void> {
  try {
    await within(READ_LIMIT_MS, 'reading the stored wallet', assertOwnWallet());
  } catch (error) {
    const isAnotherWallet = error instanceof StoredWalletError && error.refusal === 'changed';
    if (policy.enabled || isAnotherWallet) throw error;
    logger.error('Reading the stored wallet', error);
  }
}

/**
 * Saves limits for the account they were edited for, `accountKey`
 * (`accountIdToSliceKey`), and only while that account is the active one. The
 * comparison reads the store at the moment of saving, not the page's last
 * render. Limits have no network: an account has one set of them. Every page
 * that changes limits or turns agent mode on goes this way. A window whose wallet
 * is not the stored one saves none.
 *
 * @returns what the service worker read back; without its answer, that the wallet
 *   could not check; `'another-account'` when another one is active, and nothing is
 *   saved then.
 */
export function useSaveAgentPolicyFor(): (
  accountKey: string,
  policy: AgentPolicy,
  openedWith: AccountLimits
) => Promise<SavedLimits | 'another-account'> {
  const store = useStore<RootState>();
  return useCallback(
    async (accountKey: string, policy: AgentPolicy, openedWith: AccountLimits) => {
      if (accountIdToSliceKey(selectCurrentAccount(store.getState())) !== accountKey) {
        return 'another-account';
      }
      const wasOn = typeof openedWith === 'object' && openedWith.enabled;
      let isAsked = false;
      try {
        await assertMaySave(policy);
        isAsked = true;
        return await askToSaveLimits(connectForLimits, {
          accountId: accountKey,
          limits: policy,
          openedWith,
        });
      } catch (error) {
        logger.error('Saving the limits', error);
        if (!isAsked && !wasOn) return { outcome: 'agent-mode-stays-off' };
        const isTurningOff = !policy.enabled && wasOn;
        return { outcome: isTurningOff ? 'agent-mode-not-checked' : 'limits-not-checked' };
      }
    },
    [store]
  );
}
