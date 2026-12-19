import { useQuery } from '@tanstack/react-query';

/* HACK -- Cat21: also the BTC-only balance config. Upstream:
import { createBtcBalanceQueryConfig } from '@leather.io/queries';
*/
import {
  createBtcBalanceQueryConfig,
  createBtcBalanceWithoutQuoteQueryConfig,
} from '@leather.io/queries';
import type { AccountRequest } from '@leather.io/services';

import { useUserSettings } from '@app/hooks/use-user-settings';
import { balanceQueryOptionsWithRefetch } from '@app/query/common/balance-query-options';

export function useGetBtcAccountBalanceQuery(request: AccountRequest) {
  const settings = useUserSettings();
  return useQuery({
    ...createBtcBalanceQueryConfig(request, settings),
    ...balanceQueryOptionsWithRefetch,
  });
}

/* HACK -- Cat21: the account's BTC balance with no price read; it stays known
   while the price service is down. */
export function useGetBtcAccountBalanceWithoutQuoteQuery(request: AccountRequest) {
  const settings = useUserSettings();
  return useQuery({
    ...createBtcBalanceWithoutQuoteQueryConfig(request, settings),
    ...balanceQueryOptionsWithRefetch,
  });
}
