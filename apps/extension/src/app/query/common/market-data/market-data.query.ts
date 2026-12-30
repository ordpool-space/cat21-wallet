/* HACK -- Cat21: the page of a token reads the price its balances read. Upstream:
import { useQuery } from '@tanstack/react-query';

import type { FungibleAssetId, FungibleCryptoAsset } from '@leather.io/models';
import { createMarketDataByAssetIdQueryConfig } from '@leather.io/queries';
import { getAssetId } from '@leather.io/utils';

import { useUserSettings } from '@app/hooks/use-user-settings';
*/
import type { FungibleCryptoAsset } from '@leather.io/models';

import { toFetchState } from '@app/services/fetch-state';

import { useBtcPrice } from './market-data.hooks';

/* HACK -- Cat21: one price for the page and its balances: they change together, and are missing
   together. Upstream:
export function useMarketDataByAssetId(assetId: FungibleAssetId) {
  const settings = useUserSettings();
  return toFetchState(useQuery(createMarketDataByAssetIdQueryConfig(assetId, settings)));
}

export function useMarketData(asset: FungibleCryptoAsset) {
  const assetId = getAssetId(asset) as FungibleAssetId;
  return useMarketDataByAssetId(assetId);
}
*/
export function useMarketData(asset: FungibleCryptoAsset) {
  const { isLoading, price } = useBtcPrice();
  // Only bitcoin has a price.
  const isBitcoin = asset.protocol === 'nativeBtc';
  return toFetchState({
    data: (isBitcoin && price) || undefined,
    isLoading: isBitcoin && isLoading,
    isError: false,
    error: null,
  });
}
