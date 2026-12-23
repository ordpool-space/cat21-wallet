import { useQuery } from '@tanstack/react-query';

/* HACK -- Cat21: the BTC balance is read with no price. Upstream:
import { createBtcBalanceQueryConfig } from '@leather.io/queries';
*/
import { createBtcBalanceWithoutQuoteQueryConfig } from '@leather.io/queries';
import type { AccountRequest } from '@leather.io/services';

import { useUserSettings } from '@app/hooks/use-user-settings';
import {
  balanceQueryOptions,
  balanceQueryOptionsWithRefetch,
} from '@app/query/common/balance-query-options';

/* HACK -- Cat21: the BTC balance is read with no price. Upstream:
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
  return useQuery({
    ...createBtcBalanceWithoutQuoteQueryConfig(request, settings),
    ...balanceQueryOptionsWithRefetch,
  });
}

/* HACK -- Cat21: the same read without the timer. */
export function useGetBtcAccountBalanceOnceQuery(request: AccountRequest) {
  const settings = useUserSettings();
  return useQuery({
    ...createBtcBalanceWithoutQuoteQueryConfig(request, settings),
    ...balanceQueryOptions,
  });
}
