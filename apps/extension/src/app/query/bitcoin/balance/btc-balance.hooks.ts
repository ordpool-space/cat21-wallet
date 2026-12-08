/* HACK -- Cat21: `BtcBalance` types the three-state balance below. Upstream:
import type { AccountId } from '@leather.io/models';
*/
import type { AccountId, BtcBalance } from '@leather.io/models';
import type { AccountRequest } from '@leather.io/services';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { useAccountRequest } from '@app/services/accounts/use-account-request';
import { toFetchState } from '@app/services/fetch-state';

import {
  useGetBtcAccountBalanceQuery,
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
  | { state: 'known'; btc: BtcBalance };

export function useCurrentBtcBalance(): CurrentBtcBalance {
  const request = useAccountRequest();
  // The BTC-only balance: a price outage leaves it known, and sending possible.
  const query = useGetBtcAccountBalanceWithoutQuoteQuery(request);
  // A balance read once stays known when a later background read fails: the
  // screen keeps what the user entered, and the next read replaces it.
  if (query.data) return { state: 'known', btc: query.data };
  const balance = toFetchState(query);
  if (balance.state === 'loading') return { state: 'loading' };
  return {
    state: 'unknown',
    errorMessage: balance.state === 'error' ? balance.errorMessage : '',
    isRetrying: query.isFetching,
    retry() {
      void query.refetch();
    },
  };
}

/* HACK -- Cat21: the 0 fallback below serves only the bitcoin swap
   (`use-bitcoin-bridge-assets.tsx`); the architecture spec keeps every other
   screen on `useCurrentBtcBalance`. */
const fallbackBtcBalance = createBtcBalance(createMoney(0, 'BTC'));
const fallbackQuoteBalance = createBtcBalance(createMoney(0, 'USD'));

function useBtcBalanceWithFallback(request: AccountRequest) {
  const balance = toFetchState(useGetBtcAccountBalanceQuery(request));
  return {
    isLoading: balance.state !== 'success',
    btc: balance.value?.btc ?? fallbackBtcBalance,
    quote: balance.value?.quote ?? fallbackQuoteBalance,
  };
}

export function useCurrentBtcBalanceWithFallback() {
  const request = useAccountRequest();
  return useBtcBalanceWithFallback(request);
}

export function useBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  return toFetchState(useGetBtcAccountBalanceQuery({ account }));
}

export function useNativeSegwitBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);

  return toFetchState(
    useGetBtcAccountBalanceQuery({
      account,
      exclusions: { taprootAddresses: true },
    })
  );
}

export function useTaprootBtcAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);

  return toFetchState(
    useGetBtcAccountBalanceQuery({
      account,
      exclusions: { nativeSegwitAddresses: true },
    })
  );
}
