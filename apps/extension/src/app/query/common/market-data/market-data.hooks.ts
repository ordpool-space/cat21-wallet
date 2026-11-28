import { useCallback, useMemo } from 'react';

import {
  CryptoCurrency,
  MarketData,
  Money,
  createMarketData,
  createMarketPair,
} from '@leather.io/models';
/* HACK -- Cat21: the price comes from ordpool's API only (see below). Upstream:
import {
  pullPriceDataFromAvailableResponses,
  selectBinanceUsdPrice,
  selectCoingeckoUsdPrice,
} from '@leather.io/query';
*/
import { pullPriceDataFromAvailableResponses } from '@leather.io/query';
import { baseCurrencyAmountInQuote, calculateMeanAverage, createMoney } from '@leather.io/utils';

/* HACK -- Cat21: the price comes from ordpool's API only (see below). Upstream:
import { useBinanceMarketDataQuery } from './vendors/binance-market-data.query';
import { useCoinGeckoMarketDataQuery } from './vendors/coingecko-market-data.query';
*/
import {
  selectOrdpoolUsdPrice,
  useOrdpoolMarketDataQuery,
} from './vendors/ordpool-market-data.query';

export function useCryptoCurrencyMarketDataMeanAverage(currency: CryptoCurrency): MarketData {
  /* HACK -- Cat21: the BTC price comes from ordpool's own API, so the
     user's IP goes to no price vendor; without an answer there is no price
     (the average of nothing is 0). Upstream:
  const { data: coingecko } = useCoinGeckoMarketDataQuery(currency);
  const { data: binance } = useBinanceMarketDataQuery(currency);

  return useMemo(() => {
    const priceData = pullPriceDataFromAvailableResponses([
      { result: coingecko, selector: selectCoingeckoUsdPrice },
      { result: binance, selector: selectBinanceUsdPrice },
    ]);
  */
  const { data: ordpool } = useOrdpoolMarketDataQuery(currency);

  return useMemo(() => {
    const priceData = pullPriceDataFromAvailableResponses([
      { result: ordpool, selector: selectOrdpoolUsdPrice },
    ]);
    const meanPrice = calculateMeanAverage(priceData);

    return createMarketData(createMarketPair(currency, 'USD'), createMoney(meanPrice, 'USD'));
  }, [ordpool, currency]);
}

export function useCalculateBitcoinFiatValue() {
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');

  return useCallback(
    (value: Money) => baseCurrencyAmountInQuote(value, btcMarketData),
    [btcMarketData]
  );
}
