/* HACK -- Cat21: `BtcBalance` types the three-state balance below. Upstream:
import type { AccountId } from '@leather.io/models';
*/
import type { AccountId, BtcBalance } from '@leather.io/models';
import {
  type AccountRequest,
  type BtcAccountBalanceWithoutQuote,
  type UncheckedUtxo,
  quoteBtcBalance,
} from '@leather.io/services';

import { useKeptFailures } from '@app/common/hooks/use-kept-failures';
import { retryFailedBtcReads } from '@app/query/common/account-balance/retry-failed-btc-reads';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';
import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { useAccountRequest } from '@app/services/accounts/use-account-request';
import { toFetchState } from '@app/services/fetch-state';

import {
  useGetBtcAccountBalanceOnceQuery,
  useGetBtcAccountBalanceWithoutQuoteQuery,
} from './btc-balance.query';

/* HACK -- Cat21: the current account's balance in three states. A balance that
   could not be read is `unknown`, never 0: a 0 reads as an empty account and
   caps a send at nothing. Every screen that shows or spends the balance reads
   this. It holds BTC only: no screen reading it shows the balance in fiat, and
   it needs no price, so a price outage leaves it known. */
export type CurrentBtcBalance =
  | { state: 'loading' }
  | { state: 'unknown'; errorMessage: string; isRetrying: boolean; retry(): void }
  /* HACK -- Cat21: `unchecked` lists the coins the cat probe could not
     check; while it is not empty the available amount is not known, and a
     screen shows "Unknown" in its place (`UncheckedCoinsLine`). */
  | { state: 'known'; btc: BtcBalance; unchecked: UncheckedUtxo[] };

export function useCurrentBtcBalance(): CurrentBtcBalance {
  const request = useAccountRequest();
  // The BTC-only balance: a price outage leaves it known, and sending possible.
  const query = useGetBtcAccountBalanceWithoutQuoteQuery(request);
  const failure = useKeptFailures()('balance', query);
  // A balance read once stays known when a later background read fails: the
  // screen keeps what the user entered, and the next read replaces it.
  if (query.data) return { state: 'known', btc: query.data.btc, unchecked: query.data.unchecked };
  // One that could not be read stays unknown while it is read again.
  const balance = toFetchState(
    failure ? { isLoading: false, isError: true, error: failure } : query
  );
  if (balance.state === 'loading') return { state: 'loading' };
  return {
    state: 'unknown',
    errorMessage: balance.state === 'error' ? balance.errorMessage : '',
    isRetrying: query.isFetching,
    retry: () => retryFailedBtcReads(query),
  };
}

/* HACK -- Cat21: an account's BTC balance and its value in dollars, null while
   no price is known. The balance is read on its own, so it neither waits for the
   price nor fails with it. */
export interface PricedBtcBalance extends BtcAccountBalanceWithoutQuote {
  quote: BtcBalance | null;
}

function usePricedBalance(
  query: Parameters<typeof toFetchState<BtcAccountBalanceWithoutQuote>>[0]
) {
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const balance = toFetchState(query);
  if (balance.state !== 'success') return balance;
  const { btc, unchecked } = balance.value;
  const quote = btcMarketData ? quoteBtcBalance(btc, btcMarketData) : null;
  const value: PricedBtcBalance = { btc, unchecked, quote };
  return { state: 'success', value } as const;
}

/* HACK -- Cat21: the balances below are priced here (`usePricedBalance`), not
   in the read (`useGetBtcAccountBalanceQuery` upstream). */
export function useBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  return usePricedBalance(useGetBtcAccountBalanceWithoutQuoteQuery({ account }));
}

/* HACK -- Cat21: the same balance for a list of accounts, not read again on a timer. */
export function useListedBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  return usePricedBalance(useGetBtcAccountBalanceOnceQuery({ account }));
}

export function useNativeSegwitBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  const request: AccountRequest = { account, exclusions: { taprootAddresses: true } };
  return usePricedBalance(useGetBtcAccountBalanceWithoutQuoteQuery(request));
}

export function useTaprootBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  const request: AccountRequest = { account, exclusions: { nativeSegwitAddresses: true } };
  return usePricedBalance(useGetBtcAccountBalanceWithoutQuoteQuery(request));
}
