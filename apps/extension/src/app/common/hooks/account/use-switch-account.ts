import { useCallback } from 'react';

import type { AccountId } from '@leather.io/models';

import { useCurrentStacksAccount } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';
import { useHasSwitchedAccounts } from '@app/store/ui/ui.hooks';

import { useKeyActions } from '../use-key-actions';

/* HACK -- Cat21: no website request chooses the account, and a switch counts no Stacks balance. */

export function useSwitchAccount(callback?: () => void) {
  const { switchAccount } = useKeyActions();
  const currentAccount = useCurrentStacksAccount();
  const { setHasSwitched } = useHasSwitchedAccounts();

  const handleSwitchAccount = useCallback(
    (accountId: AccountId) => {
      setHasSwitched(true);
      switchAccount(accountId);
      if (callback) callback();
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
