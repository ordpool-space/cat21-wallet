import type { AccountId } from '@leather.io/models';
import type { AccountAvailableBalance } from '@leather.io/services';

import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
/* HACK -- Cat21: used by the upstream code below. Upstream:
import { useUserSettings } from '@app/hooks/use-user-settings';
import { toFetchState } from '@app/services/fetch-state';
*/
import { useCurrentAccountId } from '@app/store/accounts/account';

import {
  type PricedAmount,
  type PricedBtcBalance,
  useBtcBalanceRead,
  usePricedBtcBalance,
} from '../../bitcoin/balance/btc-balance.query';
import { balanceQueryOptions } from '../balance-query-options';

/* HACK -- Cat21: the sums come from the BTC balance (below). Upstream:
import { useQuery } from '@tanstack/react-query';

import type { AccountId } from '@leather.io/models';
import {
  createAccountAvailableBalanceQueryConfig,
  createAccountTotalBalanceQueryConfig,
} from '@leather.io/queries';
import type { AccountRequest } from '@leather.io/services';
*/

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
   those of its BTC balance: in bitcoin, with the value in dollars when there is a price. */
function totalOf({ btc, quote }: PricedBtcBalance): PricedAmount {
  return { btc: btc.totalBalance, quote: quote && quote.totalBalance };
}

type PricedAvailableBalance =
  | { state: 'known'; value: PricedAmount }
  | Extract<AccountAvailableBalance, { state: 'unchecked' }>;

/** Not known while the cat probe could not check a coin: that coin is held back from the amount. */
function availableOf({ btc, quote, unchecked }: PricedBtcBalance): PricedAvailableBalance {
  if (unchecked.length > 0) {
    return {
      state: 'unchecked',
      uncheckedCount: unchecked.length,
      causes: [...new Set(unchecked.map(({ cause }) => cause))],
    };
  }
  return {
    state: 'known',
    value: { btc: btc.availableBalance, quote: quote && quote.availableBalance },
  };
}

/** The BTC balance of an account, which is not read every 30 seconds: a list shows many. */
function useAccountBtcBalance<T>(accountId: AccountId, valueOf: (balance: PricedBtcBalance) => T) {
  const account = useAccountAddresses(accountId);
  return usePricedBtcBalance(useBtcBalanceRead({ account }, balanceQueryOptions), valueOf);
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
