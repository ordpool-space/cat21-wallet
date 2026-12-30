import { expect } from '@playwright/test';
import { asAnsweredNow } from '@tests/mocks/price-of-now';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

// Real answers of https://api.ordpool.space, captured 2026-12-08 with curl:
// /api/v1/prices at 21:24:48Z, and
// /api/v1/historical-price?currency=USD&timestamp=1796677204 (24 hours before
// that answer's `time`) at 21:41:30Z. Both are served as if answered now.
const CAPTURED_AT = 1_796_763_604;
const CAPTURED_PRICES =
  '{"time":1796763604,"USD":47461,"EUR":43687,"GBP":36580,"CAD":67725,"CHF":40648,"AUD":72213,"JPY":7653802}';
const CAPTURED_HISTORICAL_PRICE =
  '{"prices":[{"time":1796677200,"USD":47714}],"exchangeRates":{"USDEUR":0.92,"USDGBP":0.77,"USDCAD":1.43,"USDCHF":0.86,"USDAUD":1.52,"USDJPY":161.27}}';

/**
 * Real-extension proof that the BTC details page takes its 24h change from
 * ordpool's own prices and shows the description the wallet ships with,
 * with no request to Leather for either: a request outside the stubs fails
 * the test (live-net guard).
 */
test.describe('BTC details from ordpool and the bundled description', () => {
  test('shows the 24h change from ordpool and the bundled description', async ({
    context,
    page,
    extensionId,
    homePage,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await context.route('**/api/v1/prices', route =>
      route.fulfill({
        contentType: 'application/json',
        body: asAnsweredNow(CAPTURED_PRICES, CAPTURED_AT),
      })
    );
    let historicalReads = 0;
    await context.route('**/api/v1/historical-price**', route => {
      historicalReads += 1;
      return route.fulfill({
        contentType: 'application/json',
        body: asAnsweredNow(CAPTURED_HISTORICAL_PRICE, CAPTURED_AT),
      });
    });

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset).click();

    // (47 461 - 47 714) / 47 714 = -0.53 %, and 47 461 - 47 714 = -253 USD.
    const change = page.getByTestId(TokenDetailsSelectors.TokenDetailsPriceChange);
    await expect(change).toContainText('0.53%', { timeout: 20_000 });
    await expect(change).toContainText('$253.00');
    await expect(page.getByText(/peer-to-peer electronic cash system/u)).toBeVisible();
    expect(historicalReads).toBeGreaterThan(0);
    // The wallet has no swap.
    await expect(page.getByTestId('token-details-swap-btn')).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 900 });
    await change.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT_DIR, 'btc-details-ordpool-nachher.png') });
  });
});
