import { expect } from '@playwright/test';
import { mockMainnetTestAccountEmptyUtxosRequests } from '@tests/mocks/mock-utxos';

import { test } from '../../fixtures/fixtures';
import { mockEmptyStacksBalancesRequest } from '../../mocks/mock-stacks-balances';
import { mockEmptyStacksBalancesV2Request } from '../../mocks/mock-stacks-balances-v2';
import { HomePageSelectors } from '../../selectors/home.selectors';
import { CoreAssetSelectors } from '../../selectors/mocked-tokens.selectors';
import { TokenDetailsSelectors } from '../../selectors/token-details.selectors';

test.describe('Tokens tab', () => {
  test.describe('populated wallet', () => {
    test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
      await globalPage.setupAndUseApiCalls(extensionId);
      await onboardingPage.signInWithTestAccount(extensionId);
    });

    test('that available balance is displayed', async ({ homePage }) => {
      await expect(homePage.availableBalance).toBeVisible();
      const balanceText = await homePage.availableBalance.innerText();
      expect(balanceText).toMatch(/^\$[\d,]+\.\d{2}$/);
    });

    test('that asset list is displayed', async ({ homePage }) => {
      await expect(homePage.assetList).toBeVisible();
    });

    test('that manage tokens button opens sheet', async ({ homePage, page }) => {
      await homePage.manageTokensBtn.click();
      await expect(homePage.manageTokensAssetsList).toBeVisible();
      const sheetHeader = page.getByText('Manage tokens');
      await expect(sheetHeader).toBeVisible();
    });

    test('that core assets BTC, STX, USDCx are always visible', async ({ homePage }) => {
      const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
      const stxAsset = homePage.assetList.getByTestId(CoreAssetSelectors.StxAsset);
      const usdcxAsset = homePage.assetList.getByTestId(CoreAssetSelectors.UsdcxAsset);

      await expect(btcAsset).toBeVisible();
      await expect(stxAsset).toBeVisible();
      await expect(usdcxAsset).toBeVisible();
    });
  });

  test.describe('Learn section', () => {
    test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
      await globalPage.setupAndUseApiCalls(extensionId);
      await onboardingPage.signInWithTestAccount(extensionId);
    });

    /* HACK -- Cat21: Home shows no learn section: no Leather getting-started
       guide, and Stacks is off, so no sBTC or Stacking guide. Upstream:
    test('should show Learn section with all items', async ({ page }) => {
      const learn = page.getByTestId('tokens-learn');
      await expect(learn).toBeVisible();
      await expect(page.getByText('Getting Started with Leather')).toBeVisible();
      await expect(page.getByText('What is sBTC?')).toBeVisible();
      await expect(page.getByText('Learn more about stacking')).toBeVisible();
    });
    */
    test('shows the token list and no Learn section', async ({ page }) => {
      await expect(page.getByTestId(HomePageSelectors.AssetList)).toBeVisible();
      await expect(page.getByTestId('tokens-learn')).toHaveCount(0);
      await expect(page.getByText('Getting Started with Leather')).toHaveCount(0);
      await expect(page.getByText('What is sBTC?')).toHaveCount(0);
      await expect(page.getByText('Learn more about stacking')).toHaveCount(0);
    });
  });

  test.describe('empty wallet', () => {
    test.beforeEach(async ({ extensionId, globalPage, onboardingPage, page }) => {
      await globalPage.setupAndUseApiCalls(extensionId);
      await mockEmptyStacksBalancesRequest(page);
      await mockEmptyStacksBalancesV2Request(page);
      await mockMainnetTestAccountEmptyUtxosRequests(page);
      await onboardingPage.signInWithTestAccount(extensionId);
    });

    // HACK -- Cat21: the wallet sells no bitcoin and opens no provider that does.
    test('that available balance shows no buy button', async ({ homePage, page }) => {
      await expect(homePage.assetList).toBeVisible();
      await expect(page.getByRole('button', { name: 'Buy' })).toHaveCount(0);
    });

    test('that asset list is displayed', async ({ homePage }) => {
      await expect(homePage.assetList).toBeVisible();
    });

    test('that core assets BTC, STX, USDCx are always visible', async ({ homePage }) => {
      const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
      const stxAsset = homePage.assetList.getByTestId(CoreAssetSelectors.StxAsset);
      const usdcxAsset = homePage.assetList.getByTestId(CoreAssetSelectors.UsdcxAsset);

      await expect(btcAsset).toBeVisible();
      await expect(stxAsset).toBeVisible();
      await expect(usdcxAsset).toBeVisible();
    });

    test('that zero balance btc/stx assets display their balance and no buy button', async ({
      homePage,
    }) => {
      await expect(homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset)).toContainText(
        '$0.00'
      );
      await expect(homePage.assetList.getByTestId(CoreAssetSelectors.StxAsset)).toContainText(
        '$0.00'
      );
      await expect(homePage.assetList.getByRole('button', { name: 'Buy' })).toHaveCount(0);
    });

    test('that clicking BTC deposit item navigates to token details', async ({
      homePage,
      page,
    }) => {
      const btcDepositItem = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
      await btcDepositItem.getByRole('button', { name: /bitcoin/i }).click();

      const tokenDetailsContainer = page.getByTestId(TokenDetailsSelectors.TokenDetailsContainer);
      await expect(tokenDetailsContainer).toBeVisible();

      const title = page.getByTestId(TokenDetailsSelectors.TokenDetailsTitle);
      await expect(title).toHaveText('Bitcoin');
    });

    test('that clicking STX deposit item navigates to token details', async ({
      homePage,
      page,
    }) => {
      const stxDepositItem = homePage.assetList.getByTestId(CoreAssetSelectors.StxAsset);
      await stxDepositItem.getByRole('button', { name: /stacks/i }).click();

      const tokenDetailsContainer = page.getByTestId(TokenDetailsSelectors.TokenDetailsContainer);
      await expect(tokenDetailsContainer).toBeVisible();

      const title = page.getByTestId(TokenDetailsSelectors.TokenDetailsTitle);
      await expect(title).toHaveText('Stacks');
    });
  });
});
