import { useCallback } from 'react';
import { useSelector } from 'react-redux';

import type { AccountId } from '@leather.io/models';

import { RootState } from '@app/store';

import { useCurrentAccountId } from '../../account';
import { selectStacksAccountById, selectStacksAccountState } from './stacks-account.selectors';

/* HACK -- Cat21: the current account never comes from a website request, and nobody asks for its
   Stacks address alone. */

export function useStacksAccounts() {
  return useSelector(selectStacksAccountState);
}

export function useStacksAccount(accountId: AccountId) {
  const selector = useCallback(
    (state: RootState) => selectStacksAccountById(state, accountId),
    [accountId]
  );
  return useSelector(selector);
}

export function useCurrentStacksAccount() {
  return useStacksAccount(useCurrentAccountId());
}
