/* HACK -- Cat21: `BtcBalance` types the three-state balance below. Upstream:
import type { AccountId } from '@leather.io/models';
*/
import type { AccountId, BtcBalance } from '@leather.io/models';
import type { UncheckedUtxo } from '@leather.io/services';

import { useKeptFailures } from '@app/common/hooks/use-kept-failures';
import { retryFailedBtcReads } from '@app/query/common/account-balance/retry-failed-btc-reads';
import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { useAccountRequest } from '@app/services/accounts/use-account-request';
import { isFirstReadRunning, toFetchState } from '@app/services/fetch-state';

// HACK -- Cat21: upstream: import { useGetBtcAccountBalanceQuery } from './btc-balance.query';
import { useGetBtcAccountBalanceWithoutQuoteQuery, usePricedBtcBalance } from './btc-balance.query';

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
    failure
      ? { isLoading: false, isError: true, error: failure }
      : { isLoading: isFirstReadRunning(query), isError: false, error: null }
  );
  if (balance.state === 'loading') return { state: 'loading' };
  return {
    state: 'unknown',
    errorMessage: balance.state === 'error' ? balance.errorMessage : '',
    isRetrying: query.isFetching,
    retry: () => retryFailedBtcReads(query),
  };
}

/* HACK -- Cat21: a price outage leaves the balance known. Upstream:
export function useBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  return toFetchState(useGetBtcAccountBalanceQuery({ account }));
}
*/
export function useBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  const query = useGetBtcAccountBalanceWithoutQuoteQuery({ account });
  return usePricedBtcBalance({ account }, query, balance => balance);
}

export function useNativeSegwitBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);

  /* HACK -- Cat21: a price outage leaves the balance known. Upstream:
  return toFetchState(
    useGetBtcAccountBalanceQuery({
      account,
      exclusions: { taprootAddresses: true },
    })
  );
  */
  const request = { account, exclusions: { taprootAddresses: true } };
  const query = useGetBtcAccountBalanceWithoutQuoteQuery(request);
  return usePricedBtcBalance(request, query, balance => balance);
}

export function useTaprootBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);

  /* HACK -- Cat21: a price outage leaves the balance known. Upstream:
  return toFetchState(
    useGetBtcAccountBalanceQuery({
      account,
      exclusions: { nativeSegwitAddresses: true },
    })
  );
  */
  const request = { account, exclusions: { nativeSegwitAddresses: true } };
  const query = useGetBtcAccountBalanceWithoutQuoteQuery(request);
  return usePricedBtcBalance(request, query, balance => balance);
}
