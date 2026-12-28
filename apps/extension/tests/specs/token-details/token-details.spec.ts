import { expect } from '@playwright/test';

import { test } from '../../fixtures/fixtures';
// HACK -- Cat21: the coins are answered on the Esplora address routes.
import { mockEsploraAddressCoins } from '../../mocks/mock-utxos';
import { CoreAssetSelectors } from '../../selectors/mocked-tokens.selectors';
import { TokenDetailsSelectors } from '../../selectors/token-details.selectors';

test.describe('Token details', () => {
  test.describe('BTC token details', () => {
    test.describe('populated wallet', () => {
      test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
        await globalPage.setupAndUseApiCalls(extensionId);
        await onboardingPage.signInWithTestAccount(extensionId);
      });

      test('that clicking BTC opens token details', async ({ homePage, page }) => {
        const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
        await btcAsset.click();

        const tokenDetailsContainer = page.getByTestId(TokenDetailsSelectors.TokenDetailsContainer);
        await expect(tokenDetailsContainer).toBeVisible();

        const title = page.getByTestId(TokenDetailsSelectors.TokenDetailsTitle);
        await expect(title).toHaveText('Bitcoin');
      });

      test('that token overview shows balance', async ({ homePage, page }) => {
        const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
        await btcAsset.click();

        const overview = page.getByTestId(TokenDetailsSelectors.TokenOverview);
        await expect(overview).toBeVisible();

        const amount = page.getByTestId(TokenDetailsSelectors.TokenOverviewAmount);
        await expect(amount).toBeVisible();
        const amountText = await amount.innerText();
        expect(amountText).toContain('BTC');

        const fiatAmount = page.getByTestId(TokenDetailsSelectors.TokenOverviewFiatAmount);
        await expect(fiatAmount).toBeVisible();
        const fiatText = await fiatAmount.innerText();
        expect(fiatText).toMatch(/^\$[\d,]+\.\d{2}/);
      });

      test('that token details section shows price info', async ({ homePage, page }) => {
        const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
        await btcAsset.click();

        const name = page.getByTestId(TokenDetailsSelectors.TokenDetailsName);
        await expect(name).toHaveText(/Bitcoin \(BTC\)/);

        const price = page.getByTestId(TokenDetailsSelectors.TokenDetailsPrice);
        await expect(price).toBeVisible();
        const priceText = await price.innerText();
        expect(priceText).toMatch(/\$/);

        const layer = page.getByTestId(TokenDetailsSelectors.TokenDetailsLayer);
        await expect(layer).toHaveText(/Layer 1 \(Bitcoin\)/);
      });

      test('that action buttons are visible', async ({ homePage, page }) => {
        const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
        await btcAsset.click();

        await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsSendButton)).toBeVisible();
        await expect(
          page.getByTestId(TokenDetailsSelectors.TokenDetailsReceiveButton)
        ).toBeVisible();
        // HACK -- Cat21: the wallet has no swap. Upstream:
        // await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsSwapButton)).toBeVisible();
        await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsSwapButton)).toHaveCount(0);
      });

      test('that back button returns to home', async ({ homePage, page }) => {
        const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
        await btcAsset.click();

        await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsContainer)).toBeVisible();

        const backButton = page.getByTestId(TokenDetailsSelectors.TokenDetailsBackButton);
        await backButton.click();

        await expect(homePage.assetList).toBeVisible();
      });

      test('that receive modal opens from BTC token details', async ({ homePage, page }) => {
        const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
        await btcAsset.click();

        const receiveButton = page.getByTestId(TokenDetailsSelectors.TokenDetailsReceiveButton);
        await receiveButton.click();

        await expect(page.getByText('RECEIVE BTC')).toBeVisible();
      });
    });

    test.describe('empty wallet', () => {
      test.beforeEach(async ({ extensionId, globalPage, onboardingPage, page }) => {
        await globalPage.setupAndUseApiCalls(extensionId);
        await mockEsploraAddressCoins(page, []);
        await onboardingPage.signInWithTestAccount(extensionId);
      });

      test('that BTC token details shows zero balance', async ({ homePage, page }) => {
        const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
        await btcAsset.click();

        const amount = page.getByTestId(TokenDetailsSelectors.TokenOverviewAmount);
        await expect(amount).toBeVisible();
        const amountText = await amount.innerText();
        expect(amountText).toContain('0');
        expect(amountText).toContain('BTC');
      });
    });
  });

  test.describe('direct URL navigation', () => {
    test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
      await globalPage.setupAndUseApiCalls(extensionId);
      await onboardingPage.signInWithTestAccount(extensionId);
    });

    test('that navigating directly to BTC token URL loads token details', async ({
      homePage,
      page,
    }) => {
      await homePage.page.waitForSelector('[data-testid="BTC"]');
      await page.evaluate(() => {
        window.location.hash = '#/token/btc';
      });

      const tokenDetailsContainer = page.getByTestId(TokenDetailsSelectors.TokenDetailsContainer);
      await expect(tokenDetailsContainer).toBeVisible();

      const title = page.getByTestId(TokenDetailsSelectors.TokenDetailsTitle);
      await expect(title).toHaveText('Bitcoin');
    });
  });
});
