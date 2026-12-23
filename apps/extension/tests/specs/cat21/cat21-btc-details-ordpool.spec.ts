import { expect } from '@playwright/test';
import { capturedPriceDay } from '@tests/mocks/mock-market-data';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';
import { withPresentTime } from '../../fixtures/live-net-stubs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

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
        body: withPresentTime(capturedPriceDay.prices),
      })
    );
    let historicalReads = 0;
    await context.route('**/api/v1/historical-price**', route => {
      historicalReads += 1;
      return route.fulfill({
        contentType: 'application/json',
        body: withPresentTime(capturedPriceDay.dayBefore, 24 * 60 * 60),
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
