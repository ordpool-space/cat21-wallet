import { useQuery } from '@tanstack/react-query';

import { CryptoCurrency } from '@leather.io/models';
import { marketDataQueryOptions } from '@leather.io/query';
import { type OrdpoolPrices, fetchOrdpoolPrices } from '@leather.io/services';

/** The USD price from a prices answer, in the shape the market-data average reads. */
export function selectOrdpoolUsdPrice(prices: OrdpoolPrices): number {
  return prices.USD;
}

/**
 * The BTC price the send, fee and PSBT screens and the cat21 dialogs show fiat
 * values with: ordpool's (`fetchOrdpoolPrices`), the same the balance shows.
 * Only BTC has a price there; without an answer no fiat value is shown.
 */
export function useOrdpoolMarketDataQuery(currency: CryptoCurrency) {
  return useQuery({
    queryFn: () => fetchOrdpoolPrices(),
    // Keyed per currency: only BTC has a price there, and another currency
    // must never read the cached BTC answer.
    queryKey: ['ordpool-prices', currency],
    enabled: currency === 'BTC',
    ...marketDataQueryOptions,
  });
}
