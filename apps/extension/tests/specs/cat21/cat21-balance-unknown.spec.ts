import { expect } from '@playwright/test';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

/**
 * Real-extension proof that a balance the wallet could not read is shown as
 * unknown, never as 0, and that the BTC send form, whose send limit is that
 * balance, does not open on it. Every address lookup of the account's coin
 * read (`/api/address/<a>/txs` and `/utxo`, which the balance is summed from)
 * answers 503 for the whole test.
 */
test.describe('An unread BTC balance is unknown, never 0', () => {
  test('the BTC send page says the balance is unknown and opens no form', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    let failedReads = 0;
    await context.route('**/api/address/**', route => {
      failedReads += 1;
      return route.fulfill({ status: 503, body: 'unavailable' });
    });

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    // The asset list offers no way in: its BTC row shows an error and opens
    // nothing while the balance is unread. The send page is reached directly,
    // as the popup reaches it when it restores an unfinished send form.
    await page.setViewportSize({ width: 390, height: 760 });
    await page.goto(`chrome-extension://${extensionId}/popup.html#/send/btc`);

    const notice = page.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown);
    await expect(notice).toBeVisible({ timeout: 20_000 });
    await expect(notice).toContainText('Balance unknown');
    // The reason names the host and status, never the account's descriptor.
    const reason = page.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownReason);
    await expect(reason).toContainText('503 Service Unavailable');
    await expect(reason).not.toContainText('xpub');
    await expect(page.getByTestId(SendCryptoAssetSelectors.BtcBalanceRetry)).toBeVisible();
    await expect(page.getByTestId(SendCryptoAssetSelectors.SendForm)).toHaveCount(0);
    expect(failedReads).toBeGreaterThan(0);
    await page.screenshot({ path: path.join(OUT_DIR, 'guthaben-unbekannt-senden-nachher.png') });
  });

  test('the choice before sending says it too, and bitcoin cannot be chosen', async ({
    context,
    page,
    extensionId,
    homePage,
    onboardingPage,
  }) => {
    await context.route('**/api/address/**', route =>
      route.fulfill({ status: 503, body: 'unavailable' })
    );
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.setViewportSize({ width: 390, height: 760 });

    await homePage.goToSendFromTransfer();
    const choice = page.getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage);
    await expect(choice.getByTestId('btc-row-balance-unknown')).toHaveText('Balance unknown', {
      timeout: 20_000,
    });
    await expect(choice.getByTestId('btc-row-balance-retry')).toHaveText('Try again');
    await expect(choice.getByTestId(CoreAssetSelectors.BtcAsset)).toHaveCount(0);
  });
});
