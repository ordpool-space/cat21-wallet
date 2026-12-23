import type { Page } from '@playwright/test';

import { withPresentTime } from '../fixtures/live-net-stubs';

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
// 2026-11-28T15:38:39Z with curl.
const capturedOrdpoolPrices =
  '{"time":1795878000,"USD":59273,"EUR":54255,"GBP":45345,"CAD":84461,"CHF":49623,"AUD":89221,"JPY":9461860}';

// Real answers of https://api.ordpool.space, captured 2026-12-08 with curl:
// /api/v1/prices at 21:24:48Z, and
// /api/v1/historical-price?currency=USD&timestamp=1796677204 (24 hours before
// that answer's `time`) at 21:41:30Z.
export const capturedPriceDay = {
  prices:
    '{"time":1796763604,"USD":47461,"EUR":43687,"GBP":36580,"CAD":67725,"CHF":40648,"AUD":72213,"JPY":7653802}',
  dayBefore:
    '{"prices":[{"time":1796677200,"USD":47714}],"exchangeRates":{"USDEUR":0.92,"USDGBP":0.77,"USDCAD":1.43,"USDCHF":0.86,"USDAUD":1.52,"USDJPY":161.27}}',
} as const;

export async function mockMarketDataRequests(page: Page) {
  await page.route('**/api.ordpool.space/api/v1/prices', route =>
    route.fulfill({ contentType: 'application/json', body: withPresentTime(capturedOrdpoolPrices) })
  );
}
