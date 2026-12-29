import { useQuery } from '@tanstack/react-query';

/* HACK -- Cat21: the sums come from the BTC balance (below). Upstream:
import type { AccountId } from '@leather.io/models';
import {
  createAccountAvailableBalanceQueryConfig,
  createAccountTotalBalanceQueryConfig,
} from '@leather.io/queries';
import type { AccountRequest } from '@leather.io/services';
*/
import type { AccountId, Money } from '@leather.io/models';
import { createBtcBalanceWithoutQuoteQueryConfig } from '@leather.io/queries';
import type { AccountAvailableBalance } from '@leather.io/services';

import { useUserSettings } from '@app/hooks/use-user-settings';
import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
/* HACK -- Cat21: used by the upstream code below. Upstream:
import { toFetchState } from '@app/services/fetch-state';
*/
import { useCurrentAccountId } from '@app/store/accounts/account';

import {
  type PricedBtcBalance,
  usePricedBtcBalance,
} from '../../bitcoin/balance/btc-balance.query';
import { balanceQueryOptions } from '../balance-query-options';

export function useCurrentAccountAvailableBalance() {
  const currentAccount = useCurrentAccountId();
  return useAccountAvailableBalance(currentAccount);
}

function useAccountAvailableBalance(accountId: AccountId) {
  /* HACK -- Cat21: from the BTC balance, whose coins are read without the price. Upstream:
  const account = useAccountAddresses(accountId);
  return toFetchState(useGetAccountAvailableBalanceQuery({ account }));
  */
  return useAccountBtcBalance(accountId, availableOf);
}

export function useCurrentAccountTotalBalance() {
  const currentAccount = useCurrentAccountId();
  return useAccountTotalBalance(currentAccount);
}

export function useAccountTotalBalance(accountId: AccountId) {
  /* HACK -- Cat21: from the BTC balance, whose coins are read without the price. Upstream:
  const account = useAccountAddresses(accountId);
  return toFetchState(useGetAccountTotalBalanceQuery({ account }));
  */
  return useAccountBtcBalance(accountId, totalOf);
}

/* HACK -- Cat21: bitcoin is all an account holds here, so its total and its available balance are
   those of its BTC balance: in dollars with a price, in BTC without one. */
function totalOf({ btc, quote }: PricedBtcBalance): Money {
  return (quote ?? btc).totalBalance;
}

/** Not known while the cat probe could not check a coin: that coin is held back from the amount. */
function availableOf({ btc, quote, unchecked }: PricedBtcBalance): AccountAvailableBalance {
  if (unchecked.length > 0) {
    return {
      state: 'unchecked',
      uncheckedCount: unchecked.length,
      causes: [...new Set(unchecked.map(({ cause }) => cause))],
    };
  }
  return { state: 'known', value: (quote ?? btc).availableBalance };
}

/** The BTC balance of an account, which is not read every 30 seconds: a list shows many. */
function useAccountBtcBalance<T>(accountId: AccountId, valueOf: (balance: PricedBtcBalance) => T) {
  const account = useAccountAddresses(accountId);
  const settings = useUserSettings();
  const query = useQuery({
    ...createBtcBalanceWithoutQuoteQueryConfig({ account }, settings),
    ...balanceQueryOptions,
  });
  return usePricedBtcBalance({ account }, query, valueOf);
}

/* HACK -- Cat21: these two need the price. Upstream:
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
