import { expect } from '@playwright/test';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';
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

  test('leaves the balance on Home in BTC, and bitcoin can be chosen for sending', async ({
    context,
    page,
    extensionId,
    homePage,
    onboardingPage,
    sendPage,
  }) => {
    let failedPriceReads = 0;
    await context.route('**/api/v1/prices', route => {
      failedPriceReads += 1;
      return route.fulfill({ status: 503, body: 'unavailable' });
    });
    await context.route('**/v1/fees/precise', route =>
      route.fulfill({ json: preciseFeesFixture() })
    );
    fs.mkdirSync(OUT_DIR, { recursive: true });

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.setViewportSize({ width: 390, height: 760 });

    const row = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
    const amounts = [
      page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText),
      page.getByTestId(HomePageSelectors.AvailableBalance),
    ];
    for (const amount of amounts) {
      await expect(amount).toContainText(/\d\sBTC/u, { timeout: 20_000 });
      await expect(amount).not.toContainText('$');
    }
    // The row names the unit below "Bitcoin", beside the amount.
    await expect(row).toHaveText(/^BitcoinBTC[\d.]+\s*$/u);
    await page.screenshot({ path: path.join(OUT_DIR, 'preis-unbekannt-home-nachher.png') });

    await homePage.goToSendFromTransfer();
    const choice = page.getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage);
    await expect(choice.getByTestId(CoreAssetSelectors.BtcAsset)).toHaveText(
      /^BitcoinBTC[\d.]+\s*$/u
    );
    await expect(choice).not.toContainText('$');
    await page.screenshot({ path: path.join(OUT_DIR, 'preis-unbekannt-auswahl-nachher.png') });
    await sendPage.selectBtcAndGoToSendForm();
    expect(failedPriceReads).toBeGreaterThan(0);
  });

  test('leaves the page of bitcoin with its balance and its history in BTC', async ({
    context,
    page,
    extensionId,
    homePage,
    onboardingPage,
  }) => {
    let failedPriceReads = 0;
    await context.route('**/api/v1/prices', route => {
      failedPriceReads += 1;
      return route.fulfill({ status: 503, body: 'unavailable' });
    });
    fs.mkdirSync(OUT_DIR, { recursive: true });

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.setViewportSize({ width: 390, height: 1400 });
    await homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset).click();

    const overview = page.getByTestId(TokenDetailsSelectors.TokenOverviewAmount);
    await expect(overview).toHaveText(/^[\d.]+ BTC$/u, { timeout: 20_000 });
    await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsName)).toBeVisible();
    await expect(page.getByTestId(TokenDetailsSelectors.TokenOverviewFiatAmount)).toHaveCount(0);
    await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsPrice)).toHaveCount(0);
    await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsPriceChange)).toHaveCount(0);
    await expect(page.getByText('Activity', { exact: true }).last()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText('Activity unavailable')).toHaveCount(0);
    await expect(page.getByText(/^[+\u2212] [\d.]+\sBTC$/u).first()).toBeVisible();
    await expect(page.getByText('$')).toHaveCount(0);
    expect(failedPriceReads).toBeGreaterThan(0);
    await page.screenshot({ path: path.join(OUT_DIR, 'preis-unbekannt-bitcoin-nachher.png') });
  });
});
