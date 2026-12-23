import { expect } from '@playwright/test';
import { mockTestAccountStacksTxsRequestsWithPendingTx } from '@tests/mocks/mock-stacks-txs';
import {
  mockEsploraAddressCoins,
  mockMainnetTestAccountEmptyUtxosRequests,
} from '@tests/mocks/mock-utxos';

import { test } from '../../fixtures/fixtures';
import { mockEmptyStacksBalancesRequest } from '../../mocks/mock-stacks-balances';
import { mockEmptyStacksBalancesV2Request } from '../../mocks/mock-stacks-balances-v2';
import { CoreAssetSelectors } from '../../selectors/mocked-tokens.selectors';

test.describe('Fund', () => {
  test.describe('wallet with activity', () => {
    test.beforeEach(async ({ extensionId, globalPage, onboardingPage, page }) => {
      await globalPage.setupAndUseApiCalls(extensionId);
      await mockEmptyStacksBalancesRequest(page);
      await mockEmptyStacksBalancesV2Request(page);
      await mockTestAccountStacksTxsRequestsWithPendingTx(page);
      // HACK -- Cat21: every address of the account is unused.
      await mockEsploraAddressCoins(page, []);
      await onboardingPage.signInWithTestAccount(extensionId);
    });
    test('that STX asset shows $0.00 if STX has activity', async ({ homePage }) => {
      const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);
      const stxAsset = homePage.assetList.getByTestId(CoreAssetSelectors.StxAsset);

      await expect(btcAsset).toContainText('$0.00');
      await expect(stxAsset).toContainText('$0.00');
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
    test('that STX asset shows no buy button', async ({ homePage, page }) => {
      await expect(homePage.assetList.getByTestId(CoreAssetSelectors.StxAsset)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Buy' })).toHaveCount(0);
    });
    // HACK -- Cat21: the wallet sells no bitcoin and opens no provider that does.
    test('that BTC asset shows no buy button', async ({ homePage, page }) => {
      await expect(homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Buy' })).toHaveCount(0);
    });
  });
});
