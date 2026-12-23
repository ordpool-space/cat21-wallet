import { useQuery } from '@tanstack/react-query';

import { createActivityView } from '@leather.io/features';
import { type AccountAddresses, type Activity, type CryptoAsset } from '@leather.io/models';
import {
  createActivityByAssetQueryConfig,
  createActivityWithoutBtcQuoteQueryConfig,
  createBtcActivityWithoutQuoteQueryConfig,
} from '@leather.io/queries';

import { useUserSettings } from '@app/hooks/use-user-settings';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';

import { withBtcQuote } from './with-btc-quote';

/* HACK -- Cat21: the activity is read without the BTC price and priced here, so
   it neither waits for the price nor fails with it. Upstream reads both at once
   (`createActivityQueryConfig`). */
function useToActivityViews() {
  const { network } = useUserSettings();
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  return (activity: Activity[]) =>
    activity.map(item => createActivityView(withBtcQuote(item, btcMarketData), network));
}

export function useActivity(account: AccountAddresses) {
  const settings = useUserSettings();
  return useQuery({
    ...createActivityWithoutBtcQuoteQueryConfig(account, settings),
    select: useToActivityViews(),
  });
}

export function useActivityByAsset(account: AccountAddresses, asset: CryptoAsset) {
  const settings = useUserSettings();
  const select = useToActivityViews();
  const config =
    asset.protocol === 'nativeBtc'
      ? createBtcActivityWithoutQuoteQueryConfig(account, settings)
      : createActivityByAssetQueryConfig(account, asset, settings);
  return useQuery({ ...config, select });
}
