import type { Page } from '@playwright/test';

import { asAnsweredNow } from './price-of-now';

// HACK -- Cat21: the wallet asks no price vendor; its BTC price comes from
// api.ordpool.space, answered here with a captured response (the block below
// is the upstream mock, kept as line comments because its globs contain `*/`).
// Upstream:
// export async function mockMarketDataRequests(page: Page) {
//   await page.route('**/api.coingecko.com/api/v3/simple/price**', route =>
//     route.fulfill({
//       json: { bitcoin: { usd: 45000 } },
//     })
//   );
//
//   await page.route('**/api1.binance.com/api/v3/ticker/price**', route =>
//     route.fulfill({
//       json: { symbol: 'BTCUSDT', price: '45000.00' },
//     })
//   );
// }

// A real answer of https://api.ordpool.space/api/v1/prices, captured
// 2026-11-28T15:38:39Z with curl; `capturedAt` is its own `time`.
const capturedAt = 1_795_878_000;
const capturedOrdpoolPrices =
  '{"time":1795878000,"USD":59273,"EUR":54255,"GBP":45345,"CAD":84461,"CHF":49623,"AUD":89221,"JPY":9461860}';

export async function mockMarketDataRequests(page: Page) {
  await page.route('**/api.ordpool.space/api/v1/prices', route =>
    route.fulfill({
      contentType: 'application/json',
      body: asAnsweredNow(capturedOrdpoolPrices, capturedAt),
    })
  );
}
