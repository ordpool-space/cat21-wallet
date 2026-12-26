import type { BrowserContext } from '@playwright/test';

/**
 * Nobody spends a coin: `GET /txs/outspends?txids=<txid>,...` gives per transaction the
 * spend of each output. A transaction the server knows (`isKnown`) has one, unspent; for
 * one it does not know the server answers 200 too, with an empty list in its place. The
 * service worker asks it before Confirm and once more after it, and about a send whose
 * outcome is not known.
 */
export async function mockNothingSpent(
  context: BrowserContext,
  isKnown: (txid: string) => boolean
) {
  await context.route('**/txs/outspends?*', route => {
    const txids = new URL(route.request().url()).searchParams.get('txids')?.split(',') ?? [];
    return route.fulfill({ json: txids.map(txid => (isKnown(txid) ? [{ spent: false }] : [])) });
  });
}
