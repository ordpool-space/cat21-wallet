import { expect } from '@playwright/test';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

/**
 * Real-extension proof that a 24h price change the wallet could not read is
 * shown as "Unknown" on the BTC details page, never as 0%. The price history
 * read (`/v1/market/prices/native/BTC/history`) answers 503 for the whole test.
 */
test.describe('BTC details with an unread 24h change', () => {
  test('says the 24h change is unknown', async ({
    context,
    page,
    extensionId,
    homePage,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    let failedHistoryReads = 0;
    await context.route('**/v1/market/prices/native/*/history**', route => {
      failedHistoryReads += 1;
      return route.fulfill({ status: 503, body: 'unavailable' });
    });

    // The details page also reads the BTC description, which no stub holds;
    // it answers 503 too, and the page shows no description.
    await context.route('**/v1/tokens/native/BTC/description**', route =>
      route.fulfill({ status: 503, body: 'unavailable' })
    );

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset).click();

    const change = page.getByTestId(TokenDetailsSelectors.TokenDetailsPriceChange);
    await expect(change).toContainText('Unknown', { timeout: 20_000 });
    await expect(change).not.toContainText('0%');
    expect(failedHistoryReads).toBeGreaterThan(0);

    await page.setViewportSize({ width: 390, height: 900 });
    await change.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT_DIR, 'kursaenderung-unbekannt-nachher.png') });
  });
});
