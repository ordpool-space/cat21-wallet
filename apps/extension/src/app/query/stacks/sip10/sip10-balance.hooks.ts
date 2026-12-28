import type { AccountId } from '@leather.io/models';

import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { toFetchState } from '@app/services/fetch-state';

import { useGetSip10BalanceByAssetIdQuery } from './sip10-balance.query';

export function useSip10BalanceByAssetId(accountId: AccountId, assetIdentifier: string) {
  const account = useAccountAddresses(accountId);
  return toFetchState(useGetSip10BalanceByAssetIdQuery({ account }, assetIdentifier));
}
