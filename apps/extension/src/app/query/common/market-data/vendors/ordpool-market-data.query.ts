import { useQuery } from '@tanstack/react-query';
import { currentRate } from 'ordpool-sdk/core';

import { CryptoCurrency } from '@leather.io/models';
import { marketDataQueryOptions } from '@leather.io/query';
import { type OrdpoolPrices, fetchOrdpoolPrices } from '@leather.io/services';
import { secondsInMs } from '@leather.io/utils';

/** The USD price from a prices answer, in the shape the market-data average reads. */
export function selectOrdpoolUsdPrice(prices: OrdpoolPrices): number {
  return prices.USD;
}

interface PriceReading {
  /** Reads a price that is known again every minute, for a balance that stays on the screen. */
  keepsCurrent: boolean;
}

/**
 * The BTC price the send, fee and PSBT screens and the cat21 dialogs show fiat
 * values with: ordpool's (`fetchOrdpoolPrices`), the same the balance shows.
 * Only BTC has a price there; without an answer no fiat value is shown.
 */
export function useOrdpoolMarketDataQuery(
  currency: CryptoCurrency,
  { keepsCurrent }: PriceReading = { keepsCurrent: false }
) {
  return useQuery({
    queryFn: () => fetchOrdpoolPrices(),
    // Keyed per currency: only BTC has a price there, and another currency
    // must never read the cached BTC answer.
    queryKey: ['ordpool-prices', currency],
    enabled: currency === 'BTC',
    ...marketDataQueryOptions,
    // While there is no current price, a visible window asks again, so that the fiat values appear.
    refetchInterval: query => {
      if (currentRate(query.state.data, 'USD', Date.now()) === null) return secondsInMs(30);
      return keepsCurrent && secondsInMs(60);
    },
  });
}
