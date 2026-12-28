import { useQuery } from '@tanstack/react-query';

import { createSip10BalanceByAssetIdConfig } from '@leather.io/queries';
import type { AccountRequest } from '@leather.io/services';

import { useUserSettings } from '@app/hooks/use-user-settings';
import { balanceQueryOptionsWithRefetch } from '@app/query/common/balance-query-options';

export function useGetSip10BalanceByAssetIdQuery(account: AccountRequest, assetId: string) {
  const settings = useUserSettings();
  return useQuery({
    ...createSip10BalanceByAssetIdConfig(account, assetId, settings),
    ...balanceQueryOptionsWithRefetch,
  });
}
