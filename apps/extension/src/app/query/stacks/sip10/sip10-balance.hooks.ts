import { USDCX_ASSET_ID_MAINNET, USDCX_ASSET_ID_TESTNET } from '@leather.io/constants';
import type { AccountId } from '@leather.io/models';
import type { Sip10Balance } from '@leather.io/services';
import { isSameAsset } from '@leather.io/utils';

import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { toFetchState } from '@app/services/fetch-state';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import {
  useGetSip10AccountBalanceQuery,
  useGetSip10BalanceByAssetIdQuery,
} from './sip10-balance.query';

export function useSip10BalanceByAssetId(accountId: AccountId, assetIdentifier: string) {
  const account = useAccountAddresses(accountId);
  return toFetchState(useGetSip10BalanceByAssetIdQuery({ account }, assetIdentifier));
}

export function useUsdcxAccountBalance(accountId: AccountId) {
  const account = useAccountAddresses(accountId);
  const network = useCurrentNetwork();
  return toFetchState(
    useGetSip10BalanceByAssetIdQuery(
      {
        account,
      },
      network.chain.bitcoin.mode === 'mainnet' ? USDCX_ASSET_ID_MAINNET : USDCX_ASSET_ID_TESTNET
    )
  );
}

export function useManagedSip10Tools(accountId: AccountId) {
  const enabledSip10s = useSip10AccountBalance(accountId);

  return {
    isEnabled: (token: Sip10Balance) =>
      !!enabledSip10s.value?.sip10s.find(sip10 => isSameAsset(sip10.asset, token.asset)),
  };
}

export function useSip10AccountBalance(
  accountId: AccountId,
  options?: { includeHiddenAssets?: boolean }
) {
  const account = useAccountAddresses(accountId);
  return toFetchState(
    useGetSip10AccountBalanceQuery({
      account,
      assets: { includeHiddenAssets: options?.includeHiddenAssets },
    })
  );
}
