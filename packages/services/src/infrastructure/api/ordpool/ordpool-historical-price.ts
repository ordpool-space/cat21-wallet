import { z } from 'zod';

import { requireServerFor } from '@leather.io/models';

/* HACK -- Cat21: a past BTC price from ordpool's own API
   (`/api/v1/historical-price`, the mempool price feed's stored prices). The
   backend answers the last price it recorded at or before the given time,
   an empty list when it has none, and lets a price of 0 through; both are no
   price here. */

/** The same server on every network, as for the current price. */
const historicalPriceUrl = requireServerFor('price-history', 'mainnet');

const historicalPriceSchema = z.object({
  prices: z.array(z.object({ time: z.number().int(), USD: z.number().finite().positive() })).min(1),
});

interface UsdPriceAt {
  /** When the price was recorded, Unix seconds. */
  time: number;
  /** BTC in USD, whole dollars. */
  usd: number;
}

/** The USD price of BTC recorded at or before `timestampSeconds` (Unix seconds). */
export async function fetchOrdpoolUsdPriceAt(
  timestampSeconds: number,
  signal?: AbortSignal
): Promise<UsdPriceAt> {
  const url = `${historicalPriceUrl}?currency=USD&timestamp=${timestampSeconds}`;
  const response = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`ordpool historical price: HTTP ${response.status}`);
  const [price] = historicalPriceSchema.parse(await response.json()).prices;
  return { time: price.time, usd: price.USD };
}
