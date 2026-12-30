import { useCallback, useEffect, useMemo, useReducer } from 'react';

import { currentRate } from 'ordpool-sdk/core';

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
import type { OrdpoolPrices } from '@leather.io/services';
import { baseCurrencyAmountInQuote, calculateMeanAverage, createMoney } from '@leather.io/utils';

/* HACK -- Cat21: the price comes from ordpool's API only (see below). Upstream:
import { useBinanceMarketDataQuery } from './vendors/binance-market-data.query';
import { useCoinGeckoMarketDataQuery } from './vendors/coingecko-market-data.query';
*/
import {
  selectOrdpoolUsdPrice,
  useOrdpoolMarketDataQuery,
} from './vendors/ordpool-market-data.query';

/** How long an open screen waits at most before it looks at the clock again. */
const longestWaitMs = 60_000;

/**
 * HACK -- Cat21: the prices while they count (the SDK's `currentRate`), also the ones stored by an
 * earlier window. An open screen takes them away once they count no more. A timer stands still
 * while the computer sleeps, so the clock is read at least once a minute.
 */
function useWhileCurrent(prices: OrdpoolPrices | undefined): OrdpoolPrices | undefined {
  const [, renderAgain] = useReducer((times: number) => times + 1, 0);
  const countsUntil = currentRate(prices, 'USD', Date.now())?.countsUntil;

  useEffect(() => {
    if (countsUntil === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    function look() {
      const now = Date.now();
      const rate = currentRate(prices, 'USD', now);
      if (rate === null) renderAgain();
      else timer = setTimeout(look, Math.min(rate.countsUntil - now + 1, longestWaitMs));
    }
    look();
    return () => clearTimeout(timer);
  }, [countsUntil, prices]);

  return countsUntil === undefined ? undefined : prices;
}

/* HACK -- Cat21: null when no price is known; a screen then leaves the fiat
   part out (FAMILY_UX money format), never 0. Upstream:
export function useCryptoCurrencyMarketDataMeanAverage(currency: CryptoCurrency): MarketData {
*/
export function useCryptoCurrencyMarketDataMeanAverage(
  currency: CryptoCurrency
): MarketData | null {
  /* HACK -- Cat21: the BTC price comes from ordpool's own API, so the
     user's IP goes to no price vendor; without an answer there is no price.
     Upstream:
  const { data: coingecko } = useCoinGeckoMarketDataQuery(currency);
  const { data: binance } = useBinanceMarketDataQuery(currency);

  return useMemo(() => {
    const priceData = pullPriceDataFromAvailableResponses([
      { result: coingecko, selector: selectCoingeckoUsdPrice },
      { result: binance, selector: selectBinanceUsdPrice },
    ]);
  */
  const { data } = useOrdpoolMarketDataQuery(currency);
  const ordpool = useWhileCurrent(data);

  return useMemo(() => {
    const priceData = pullPriceDataFromAvailableResponses([
      { result: ordpool, selector: selectOrdpoolUsdPrice },
    ]);
    // HACK -- Cat21: no answer means no price, not a mean of nothing (0).
    if (priceData.length === 0) return null;
    const meanPrice = calculateMeanAverage(priceData);

    return createMarketData(createMarketPair(currency, 'USD'), createMoney(meanPrice, 'USD'));
  }, [ordpool, currency]);
}

/**
 * HACK -- Cat21: the BTC price for a balance. Only a read without a current price at hand is
 * loading; one that failed is no price (`null`) until another read has one. A visible window reads
 * a known price again every minute, and it stays while it counts when that read fails.
 */
export function useBtcPrice(): { isLoading: boolean; price: MarketData | null } {
  const { isFetching, errorUpdateCount } = useOrdpoolMarketDataQuery('BTC', {
    keepsCurrent: true,
  });
  const price = useCryptoCurrencyMarketDataMeanAverage('BTC');
  return { isLoading: price === null && isFetching && errorUpdateCount === 0, price };
}

/* HACK -- Cat21: the fiat value is null when no BTC price is known. Upstream:
export function useCalculateBitcoinFiatValue() {
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');

  return useCallback(
    (value: Money) => baseCurrencyAmountInQuote(value, btcMarketData),
    [btcMarketData]
  );
}
*/
/** @knipignore -- upstream; read by its spec. */
export function useCalculateBitcoinFiatValue() {
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');

  return useCallback(
    (value: Money): Money | null =>
      btcMarketData ? baseCurrencyAmountInQuote(value, btcMarketData) : null,
    [btcMarketData]
  );
}
