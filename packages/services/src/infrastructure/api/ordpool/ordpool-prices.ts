import { z } from 'zod';

import { ORDPOOL_API_URL } from '@leather.io/models';

import { isPriceCurrent, priceRequestTimeoutMs } from './price-age';

/* HACK -- Cat21: the BTC price of the CAT-21 wallet, from ordpool's own API
   (`/api/v1/prices`, the mempool price feed: BTC in USD, EUR and other fiat
   currencies, whole units). It is the wallet's one price source, so the
   balance, the send and fee screens and the cat21 dialogs show the same fiat
   value for the same sats, and the user's IP goes to no price vendor. */

const ordpoolPricesUrl = `${ORDPOOL_API_URL}/api/v1/prices`;

/* `time`: when the backend took the price, Unix seconds; the 24h change asks
   for the price a day before it, and a price too old by it counts as none
   (price-age.ts). */
const ordpoolPricesSchema = z.object({ time: z.number().int(), USD: z.number().positive() });

export type OrdpoolPrices = z.infer<typeof ordpoolPricesSchema>;

/**
 * How long one answer serves every caller: the freshness the wallet's price
 * queries already use (`marketDataQueryOptions.staleTime` in @leather.io/query).
 * A screen that prices many items (an activity list, the account switcher)
 * then asks once, not once per item.
 */
const ordpoolPricesTtlMs = 60_000;

interface CachedAnswer {
  at: number;
  answer: Promise<OrdpoolPrices>;
}

let cached: CachedAnswer | null = null;

async function requestOrdpoolPrices(): Promise<OrdpoolPrices> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), priceRequestTimeoutMs);
  try {
    const response = await fetch(ordpoolPricesUrl, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`ordpool prices: HTTP ${response.status}`);
    return ordpoolPricesSchema.parse(await response.json());
  } finally {
    clearTimeout(timeout);
  }
}

function currentAnswer(sharedForMs: number): Promise<OrdpoolPrices> {
  const now = Date.now();
  if (cached != null && now - cached.at < sharedForMs) return cached.answer;
  const entry: CachedAnswer = { at: now, answer: requestOrdpoolPrices() };
  cached = entry;
  // A failed request is not kept: the next caller asks again. The rejection
  // itself reaches every caller of this answer.
  entry.answer.catch(() => {
    if (cached === entry) cached = null;
  });
  return entry.answer;
}

/**
 * The current prices, one request per minute for all callers in this context
 * (a request in flight is shared). A caller that needs no fresher answer
 * passes how old it may be. A price whose own time is too long ago rejects
 * like a failed read. A caller's abort signal is not passed on: the request
 * serves every caller, so one caller leaving does not end it.
 */
export async function fetchOrdpoolPrices(sharedForMs = ordpoolPricesTtlMs): Promise<OrdpoolPrices> {
  const prices = await currentAnswer(sharedForMs);
  if (!isPriceCurrent(prices, Date.now())) {
    throw new Error('ordpool prices: the price is older than 3 hours');
  }
  return prices;
}

/** Drops the shared answer, so a test starts from none. */
export function resetOrdpoolPricesCache(): void {
  cached = null;
}
