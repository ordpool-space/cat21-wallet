import { currentRate } from 'ordpool-sdk/core';
import { z } from 'zod';

import { requireServerFor } from '@leather.io/models';

import { ADDRESS_REQUEST_TIMEOUT_MS } from '../esplora/esplora-address.client';

/* HACK -- Cat21: the BTC price of the CAT-21 wallet, from ordpool's own API
   (`/api/v1/prices`, the mempool price feed: BTC in USD, EUR and other fiat
   currencies, whole units). It is the wallet's one price source, so the
   balance, the send and fee screens and the cat21 dialogs show the same fiat
   value for the same sats, and the user's IP goes to no price vendor. */

/** The same server on every network: a price names no account and no coin. */
const ordpoolPricesUrl = requireServerFor('price', 'mainnet');

/* `time`: when the backend took the price, Unix seconds; the 24h change asks
   for the price a day before it. */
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
  const response = await fetch(ordpoolPricesUrl, {
    headers: { Accept: 'application/json' },
    // A request without an answer is a failed one, so the next caller asks again.
    signal: AbortSignal.timeout(ADDRESS_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`ordpool prices: HTTP ${response.status}`);
  return ordpoolPricesSchema.parse(await response.json());
}

function currentAnswer(): Promise<OrdpoolPrices> {
  const now = Date.now();
  if (cached != null && Math.abs(now - cached.at) < ordpoolPricesTtlMs) return cached.answer;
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
 * (a request in flight is shared). A caller's abort signal is not passed on:
 * the request serves every caller, so one caller leaving does not end it.
 * Prices that count no more (the SDK's `currentRate`) reject like a failed
 * request, so no caller values an amount at an outdated price.
 */
export async function fetchOrdpoolPrices(): Promise<OrdpoolPrices> {
  const prices = await currentAnswer();
  if (currentRate(prices, 'USD', Date.now()) === null) {
    throw new Error(`ordpool prices: not a current price, taken at ${prices.time}`);
  }
  return prices;
}

/** Drops the shared answer, so a test starts from none. */
export function resetOrdpoolPricesCache(): void {
  cached = null;
}
