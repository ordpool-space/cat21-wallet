import { useQuery } from '@tanstack/react-query';

import type { FungibleCryptoAsset, HistoricalPeriod } from '@leather.io/models';
import { createPriceChangePercentageQueryConfig } from '@leather.io/queries';

import { useUserSettings } from '@app/hooks/use-user-settings';
import { toFetchState } from '@app/services/fetch-state';

/* HACK -- Cat21: `enabled` waits for a price; without one there is no change to
   measure, and nothing is asked for. */
export function usePriceChangePercentage(
  asset: FungibleCryptoAsset,
  { enabled, period }: { enabled: boolean; period?: HistoricalPeriod }
) {
  return toFetchState(usePriceChangePercentageQuery(asset, enabled, period));
}

function usePriceChangePercentageQuery(
  asset: FungibleCryptoAsset,
  enabled: boolean,
  period?: HistoricalPeriod
) {
  const settings = useUserSettings();
  return useQuery({ ...createPriceChangePercentageQueryConfig(asset, period, settings), enabled });
}
