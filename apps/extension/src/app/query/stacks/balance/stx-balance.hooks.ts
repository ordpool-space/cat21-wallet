import type { AccountId } from '@leather.io/models';

import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { toFetchState } from '@app/services/fetch-state';

import { useGetStxAccountBalanceQuery } from './stx-balance.query';

export function useStxAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  return toFetchState(useGetStxAccountBalanceQuery({ account }));
}
