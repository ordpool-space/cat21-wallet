import { expect } from '@playwright/test';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { preciseFeesFixture } from 'ordpool-sdk/core';

import { test } from '../../fixtures/fixtures';

/**
 * Real-extension proof that a price outage leaves the BTC balance known: the
 * send form opens, whose send limit is that balance. The BTC price read
 * (`api.ordpool.space/api/v1/prices`) answers 503 for the whole test; the
 * account's coins come from the captured stubs, the fee rates from the SDK's
 * captured answer.
 */
test.describe('A BTC price outage', () => {
  test('leaves the balance known and the BTC send form open', async ({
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
  });
});
