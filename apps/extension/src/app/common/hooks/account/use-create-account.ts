import { useCallback } from 'react';

import { analytics } from '@shared/utils/analytics';

import { useKeyActions } from '@app/common/hooks/use-key-actions';
import { useToast } from '@app/features/toasts/use-toast';
// HACK -- Cat21: see their use below.
import { store } from '@app/store';
import { takeBackNewAccount } from '@app/store/chains/stx-chain.actions';
import { isOwnStateStored } from '@app/store/utils/own-state-stored';

export function useCreateAccount() {
  const { createNewAccount } = useKeyActions();
  const toast = useToast();

  return useCallback(async () => {
    analytics.track('create_new_account');
    const before = store.getState();
    try {
      await createNewAccount();
      // HACK -- Cat21: only a stored account counts as created.
      if (!(await isOwnStateStored())) {
        void store.dispatch(takeBackNewAccount(before));
        throw new Error('The account was not stored');
      }
      toast.success('Account created!');
    } catch {
      toast.error('Error creating account.');
    }
  }, [createNewAccount, toast]);
}
