import type { BrowserContext } from '@playwright/test';

/**
 * Nobody spends the coin of a request: `GET /txs/outspends?txids=<txid>,...` gives per
 * transaction the spend of each output, and every transaction here has one. The service
 * worker asks it before Confirm and once more after it.
 */
export async function mockNothingSpent(context: BrowserContext) {
  await context.route('**/txs/outspends?*', route => {
    const txids = new URL(route.request().url()).searchParams.get('txids')?.split(',') ?? [];
    return route.fulfill({ json: txids.map(() => [{ spent: false }]) });
  });
}
