import { useCallback } from 'react';

import type { AccountId } from '@leather.io/models';

import { store } from '@app/store';
import { useCurrentStacksAccount } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';
import { selectStacksAccountById } from '@app/store/accounts/blockchain/stacks/stacks-account.selectors';
import { useHasSwitchedAccounts } from '@app/store/ui/ui.hooks';

import { trackSwitchAccount } from '../../analytics/track-switch-account';
import { useKeyActions } from '../use-key-actions';

/* HACK -- Cat21: no website request chooses the account. */

export function useSwitchAccount(callback?: () => void) {
  const { switchAccount } = useKeyActions();
  const currentAccount = useCurrentStacksAccount();
  const { setHasSwitched } = useHasSwitchedAccounts();

  const handleSwitchAccount = useCallback(
    (accountId: AccountId) => {
      setHasSwitched(true);
      switchAccount(accountId);
      if (callback) callback();
      const account = selectStacksAccountById(store.getState(), accountId);
      if (account) {
        trackSwitchAccount(account.address, accountId.accountIndex);
      }
    },
    [setHasSwitched, switchAccount, callback]
  );

  const getIsActive = useCallback(
    (accountId: AccountId) => {
      return (
        accountId.accountIndex === currentAccount?.accountIndex &&
        accountId.fingerprint === currentAccount?.fingerprint
      );
    },
    [currentAccount]
  );

  return { handleSwitchAccount, getIsActive };
}
