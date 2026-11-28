import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';

import { CryptoCurrency } from '@leather.io/models';
import { marketDataQueryOptions } from '@leather.io/query';

/**
 * The BTC price the wallet shows fiat values with, from ordpool's own API
 * (`/api/v1/prices`, the mempool price feed: BTC in USD, EUR and other fiat
 * currencies, whole units). It is the only price source; when it does not
 * answer, a fiat value is not shown. Only BTC has a price there.
 */
const ordpoolPricesUrl = 'https://api.ordpool.space/api/v1/prices';

const ordpoolPricesSchema = z.object({ USD: z.number().positive() });

type OrdpoolPrices = z.infer<typeof ordpoolPricesSchema>;

/** @knipignore -- tested directly by its spec, which knip does not scan. */
export async function fetchOrdpoolPrices(signal?: AbortSignal): Promise<OrdpoolPrices> {
  const response = await fetch(ordpoolPricesUrl, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`ordpool prices: HTTP ${response.status}`);
  return ordpoolPricesSchema.parse(await response.json());
}

/** The USD price from a prices answer, in the shape the market-data average reads. */
export function selectOrdpoolUsdPrice(prices: OrdpoolPrices): number {
  return prices.USD;
}

export function useOrdpoolMarketDataQuery(currency: CryptoCurrency) {
  return useQuery({
    queryFn: ({ signal }) => fetchOrdpoolPrices(signal),
    // Keyed per currency: only BTC has a price there, and another currency
    // must never read the cached BTC answer.
    queryKey: ['ordpool-prices', currency],
    enabled: currency === 'BTC',
    ...marketDataQueryOptions,
  });
}
