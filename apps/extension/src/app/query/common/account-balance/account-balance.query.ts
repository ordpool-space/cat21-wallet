import type { AccountId } from '@leather.io/models';

import {
  useBtcAccountBalance,
  useListedBtcAccountBalance,
} from '@app/query/bitcoin/balance/btc-balance.hooks';
import { useCurrentAccountId } from '@app/store/accounts/account';

import { availableOf, totalOf } from './account-balance-of';

/* HACK -- Cat21: an account holds BTC alone (`useAccountAddresses` puts no
   Stacks address into it), so its total and available balance are those of its
   BTC balance: in dollars, or in BTC while no price is known. Upstream, at the
   end of this file, reads them from the account balances service, which sums
   dollars and so needs the price. */
export function useCurrentAccountAvailableBalance() {
  const balance = useBtcAccountBalance(useCurrentAccountId());
  return balance.state === 'success' ? { ...balance, value: availableOf(balance.value) } : balance;
}

export function useCurrentAccountTotalBalance() {
  const balance = useBtcAccountBalance(useCurrentAccountId());
  return balance.state === 'success' ? { ...balance, value: totalOf(balance.value) } : balance;
}

export function useAccountTotalBalance(accountId: AccountId) {
  const balance = useListedBtcAccountBalance(accountId);
  return balance.state === 'success' ? { ...balance, value: totalOf(balance.value) } : balance;
}

/* HACK -- Cat21: the functions above stand in for these. Upstream:
import { useQuery } from '@tanstack/react-query';

import type { AccountId } from '@leather.io/models';
import {
  createAccountAvailableBalanceQueryConfig,
  createAccountTotalBalanceQueryConfig,
} from '@leather.io/queries';
import type { AccountRequest } from '@leather.io/services';

import { useUserSettings } from '@app/hooks/use-user-settings';
import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { toFetchState } from '@app/services/fetch-state';
import { useCurrentAccountId } from '@app/store/accounts/account';

import { balanceQueryOptions } from '../balance-query-options';

export function useCurrentAccountAvailableBalance() {
  const currentAccount = useCurrentAccountId();
  return useAccountAvailableBalance(currentAccount);
}

function useAccountAvailableBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  return toFetchState(useGetAccountAvailableBalanceQuery({ account }));
}

export function useCurrentAccountTotalBalance() {
  const currentAccount = useCurrentAccountId();
  return useAccountTotalBalance(currentAccount);
}

export function useAccountTotalBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  return toFetchState(useGetAccountTotalBalanceQuery({ account }));
}

function useGetAccountAvailableBalanceQuery(request: AccountRequest) {
  const settings = useUserSettings();
  return useQuery({
    ...createAccountAvailableBalanceQueryConfig(request, settings),
    ...balanceQueryOptions,
  });
}

function useGetAccountTotalBalanceQuery(request: AccountRequest) {
  const settings = useUserSettings();
  return useQuery({
    ...createAccountTotalBalanceQueryConfig(request, settings),
    ...balanceQueryOptions,
  });
}
*/
