/* HACK -- Cat21: also the hash of a key. Upstream:
import { useQuery } from '@tanstack/react-query';
*/
import { hashKey, useQuery } from '@tanstack/react-query';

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

import { useKeptFailures } from '@app/common/hooks/use-kept-failures';
import { useLastFailure } from '@app/common/hooks/use-last-failure';
import { useUserSettings } from '@app/hooks/use-user-settings';
import { balanceQueryOptionsWithRefetch } from '@app/query/common/balance-query-options';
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
  const settings = useUserSettings();
  const config = createBtcBalanceWithoutQuoteQueryConfig(request, settings);
  const query = useQuery({ ...config, ...balanceQueryOptionsWithRefetch });
  const lastFailure = useLastFailure(config.queryKey, query.error);
  return { ...query, lastFailure };
}

/** HACK -- Cat21: a BTC balance with its value in dollars, which is `null` without a price. */
export interface PricedBtcBalance extends BtcAccountBalanceWithoutQuote {
  quote: { totalBalance: Money; availableBalance: Money } | null;
}

interface BtcBalanceRead {
  data?: BtcAccountBalanceWithoutQuote;
  isLoading: boolean;
  isPending: boolean;
  isEnabled: boolean;
  fetchStatus: 'fetching' | 'paused' | 'idle';
  isError: boolean;
  error: Error | null;
  errorUpdateCount: number;
  lastFailure?: Error | null;
}

/**
 * HACK -- Cat21: what `valueOf` makes of the balance of `request` and its value in dollars. Only a
 * failed read of the coins is an error, and only their first read is loading: the balance is there
 * in BTC as soon as the coins are read, and its value in dollars joins it with the price. A balance
 * once read stays when a later read fails, and a failure stays while the coins are read again.
 */
export function usePricedBtcBalance<T>(
  request: AccountRequest,
  read: BtcBalanceRead,
  valueOf: (balance: PricedBtcBalance) => T
) {
  const settings = useUserSettings();
  // The key names the account and the network, so a failure is only ever that of its own read.
  const { queryKey } = createBtcBalanceWithoutQuoteQueryConfig(request, settings);
  const lastFailure = useKeptFailures()(hashKey(queryKey), read);
  const failure = read.data ? null : lastFailure;
  const { price } = useBtcPrice();
  function priced({ btc, unchecked }: BtcAccountBalanceWithoutQuote): PricedBtcBalance {
    const quote = price && {
      totalBalance: baseCurrencyAmountInQuote(btc.totalBalance, price),
      availableBalance: baseCurrencyAmountInQuote(btc.availableBalance, price),
    };
    return { btc, unchecked, quote };
  }
  return toFetchState({
    data: read.data && valueOf(priced(read.data)),
    isLoading: !failure && isFirstReadRunning(read),
    isError: failure !== null,
    error: failure,
  });
}
