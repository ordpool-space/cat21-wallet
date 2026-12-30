/* HACK -- Cat21: also the type of a read. Upstream:
import { useQuery } from '@tanstack/react-query';
*/
import { type UseQueryResult, useQuery } from '@tanstack/react-query';

import type { Money } from '@leather.io/models';
/* HACK -- Cat21: the BTC-only balance config. Upstream:
import { createBtcBalanceQueryConfig } from '@leather.io/queries';
*/
import { createBtcBalanceWithoutQuoteQueryConfig } from '@leather.io/queries';
/* HACK -- Cat21: also the BTC-only balance. Upstream:
import type { AccountRequest } from '@leather.io/services';
*/
import type { AccountRequest, BtcAccountBalanceWithoutQuote } from '@leather.io/services';
import { baseCurrencyAmountInQuote } from '@leather.io/utils';

import { keptFailure } from '@app/common/hooks/use-kept-failures';
import { useLastFailure } from '@app/common/hooks/use-last-failure';
import { useUserSettings } from '@app/hooks/use-user-settings';
import {
  type balanceQueryOptions,
  balanceQueryOptionsWithRefetch,
} from '@app/query/common/balance-query-options';
import { useBtcPrice } from '@app/query/common/market-data/market-data.hooks';
import { isFirstReadRunning, toFetchState } from '@app/services/fetch-state';

/* HACK -- Cat21: this one needs the price. Upstream:
export function useGetBtcAccountBalanceQuery(request: AccountRequest) {
  const settings = useUserSettings();
  return useQuery({
    ...createBtcBalanceQueryConfig(request, settings),
    ...balanceQueryOptionsWithRefetch,
  });
}
*/

/* HACK -- Cat21: the account's BTC balance with no price read; it stays known
   while the price service is down. */
export function useGetBtcAccountBalanceWithoutQuoteQuery(request: AccountRequest) {
  return useBtcBalanceRead(request, balanceQueryOptionsWithRefetch);
}

interface BtcBalanceRead {
  query: UseQueryResult<BtcAccountBalanceWithoutQuote>;
  /** Why this read failed last, on any screen: every screen names the same reason. */
  lastFailure: Error | null;
}

/** HACK -- Cat21: the same balance, read as often as `options` say. */
export function useBtcBalanceRead(
  request: AccountRequest,
  options: typeof balanceQueryOptions
): BtcBalanceRead {
  const settings = useUserSettings();
  const config = createBtcBalanceWithoutQuoteQueryConfig(request, settings);
  const query = useQuery({ ...config, ...options });
  const lastFailure = useLastFailure(config.queryKey, query.error);
  return { query, lastFailure };
}

/** HACK -- Cat21: an amount in bitcoin with its value in dollars, `null` without a price. */
export interface PricedAmount {
  btc: Money;
  quote: Money | null;
}

/** HACK -- Cat21: a BTC balance with its value in dollars, which is `null` without a price. */
export interface PricedBtcBalance extends BtcAccountBalanceWithoutQuote {
  quote: { totalBalance: Money; availableBalance: Money } | null;
}

/**
 * HACK -- Cat21: what `valueOf` makes of a balance and its value in dollars. Only a
 * failed read of the coins is an error, and only their first read is loading: the balance is there
 * in BTC as soon as the coins are read, and its value in dollars joins it with the price. A balance
 * once read stays when a later read fails, and a failure stays while the coins are read again.
 */
export function usePricedBtcBalance<T>(
  { query, lastFailure }: BtcBalanceRead,
  valueOf: (balance: PricedBtcBalance) => T
) {
  const failure = query.data ? null : keptFailure(query, lastFailure);
  const { price } = useBtcPrice();
  function priced({ btc, unchecked }: BtcAccountBalanceWithoutQuote): PricedBtcBalance {
    const quote = price && {
      totalBalance: baseCurrencyAmountInQuote(btc.totalBalance, price),
      availableBalance: baseCurrencyAmountInQuote(btc.availableBalance, price),
    };
    return { btc, unchecked, quote };
  }
  return toFetchState({
    data: query.data && valueOf(priced(query.data)),
    isLoading: !failure && isFirstReadRunning(query),
    isError: failure !== null,
    error: failure,
  });
}
