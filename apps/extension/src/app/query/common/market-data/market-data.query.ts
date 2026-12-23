import { useQuery } from '@tanstack/react-query';

import type { FungibleAssetId, FungibleCryptoAsset } from '@leather.io/models';
import { createMarketDataByAssetIdQueryConfig } from '@leather.io/queries';
import { getAssetId } from '@leather.io/utils';

import { useUserSettings } from '@app/hooks/use-user-settings';
import { toFetchState } from '@app/services/fetch-state';

import { useCryptoCurrencyMarketDataMeanAverage } from './market-data.hooks';

/* HACK -- Cat21: `enabled` leaves BTC out of this read (`useMarketData`). */
export function useMarketDataByAssetId(assetId: FungibleAssetId, enabled = true) {
  const settings = useUserSettings();
  return toFetchState(
    useQuery({ ...createMarketDataByAssetIdQueryConfig(assetId, settings), enabled })
  );
}

export function useMarketData(asset: FungibleCryptoAsset) {
  const assetId = getAssetId(asset) as FungibleAssetId;
  /* HACK -- Cat21: BTC has the wallet's one price, the same as every other
     screen. Upstream:
  return useMarketDataByAssetId(assetId);
  */
  const isBtc = asset.protocol === 'nativeBtc';
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const marketData = useMarketDataByAssetId(assetId, !isBtc);
  if (!isBtc) return marketData;
  return btcMarketData
    ? ({ state: 'success', value: btcMarketData } as const)
    : ({ state: 'error', errorMessage: 'No price' } as const);
}
