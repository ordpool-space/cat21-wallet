import { expect } from '@playwright/test';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

import { test } from '../../fixtures/fixtures';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

/**
 * Real-extension proof that a price outage leaves the BTC balance known: the
 * send form opens, whose send limit is that balance, and shows no fiat value
 * for an amount, never $0.00 (FAMILY_UX money format). The BTC price read
 * (`api.ordpool.space/api/v1/prices`) answers 503 for the whole test; the
 * account's coins come from the captured stubs, the fee rates from the SDK's
 * captured answer.
 */
test.describe('A BTC price outage', () => {
  test('leaves the balance known, the send form open and no fiat value shown', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    let failedPriceReads = 0;
    await context.route('**/api/v1/prices', route => {
      failedPriceReads += 1;
      return route.fulfill({ status: 503, body: 'unavailable' });
    });

    // The open form reads the fee rates; they come from the SDK's captured answer.
    await context.route('**/v1/fees/precise', route =>
      route.fulfill({ json: preciseFeesFixture() })
    );

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.goto(`chrome-extension://${extensionId}/popup.html#/send/btc`);

    await expect(page.getByTestId(SendCryptoAssetSelectors.SendForm)).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toHaveCount(0);
    expect(failedPriceReads).toBeGreaterThan(0);

    fs.mkdirSync(OUT_DIR, { recursive: true });
    await page.setViewportSize({ width: 390, height: 760 });
    await page.getByTestId(SendCryptoAssetSelectors.AmountFieldInput).fill('0.001');
    await expect(page.getByTestId(SendCryptoAssetSelectors.SendForm)).not.toContainText('$');
    await expect(page.getByTestId(SendCryptoAssetSelectors.SendFiatValue)).toHaveCount(0);
    await page.screenshot({ path: path.join(OUT_DIR, 'preis-unbekannt-senden-nachher.png') });
  });
});
