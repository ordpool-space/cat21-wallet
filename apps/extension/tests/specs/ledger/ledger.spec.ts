import { TEST_ACCOUNT_2_NATIVE_SEGWIT_ADDRESS } from '@tests/mocks/constants';
import { mockMainnetTestAccountStacksConfirmedTxsRequests } from '@tests/mocks/mock-stacks-txs';
import { makeLedgerTestAccountWalletState } from '@tests/page-object-models/onboarding.page';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';

import { test } from '../../fixtures/fixtures';

const specs = {
  withBitcoinAndStacksKey: makeLedgerTestAccountWalletState(['bitcoin', 'stacks']),
  withBitcoinKeysOnly: makeLedgerTestAccountWalletState(['bitcoin']),
};

test.describe('App with Ledger', () => {
  for (const [testName, state] of Object.entries(specs)) {
    test.describe(testName, () => {
      test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
        await globalPage.setupAndUseApiCalls(extensionId);
        await onboardingPage.signInWithLedgerAccount(extensionId, state);
        await mockMainnetTestAccountStacksConfirmedTxsRequests(globalPage.page);
      });

      test('that homepage renders correctly', async ({ homePage }) => {
        await test.expect(homePage.page.locator('text="Send"').first()).toBeVisible();
        await test.expect(homePage.page.locator('text="Receive"').first()).toBeVisible();
        // HACK -- Cat21: the wallet has no swap.
        await test.expect(homePage.page.locator('text="Swap"')).toHaveCount(0);
      });

      test('receive modal opens', async ({ homePage }) => {
        await homePage.goToReceiveDialog();
        test.expect(homePage.page.url()).toContain('/receive');
      });

      if (testName === 'withBitcoinAndStacksKey') {
        test('that the core asset BTC is visible', async ({ homePage }) => {
          const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);

          await test.expect(btcAsset).toBeVisible();
        });
      }

      if (testName === 'withBitcoinKeysOnly') {
        test('that you can switch accounts', async ({ homePage }) => {
          await homePage.switchAccount(1);
          const bitcoinAddress = await homePage.getReceiveNativeSegwitAddress();
          test.expect(bitcoinAddress).toEqual(TEST_ACCOUNT_2_NATIVE_SEGWIT_ADDRESS);
        });

        test('that activity page loads without errors', async ({ homePage }) => {
          const errors: Error[] = [];
          const consoleErrors: string[] = [];

          homePage.page.on('pageerror', error => {
            errors.push(error);
          });

          homePage.page.on('console', msg => {
            if (msg.type() === 'error') {
              consoleErrors.push(msg.text());
            }
          });

          await homePage.clickActivityTab();

          test.expect(homePage.page.url()).toContain('/activity');

          const activityList = homePage.page.getByTestId(ActivitySelectors.ActivityList);
          const noActivityText = homePage.page.getByText('No activity yet');

          await test.expect(activityList.or(noActivityText)).toBeVisible();

          test.expect(errors).toHaveLength(0);
          test.expect(consoleErrors).toHaveLength(0);
        });

        test('that BTC is visible', async ({ homePage }) => {
          const btcAsset = homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset);

          await test.expect(btcAsset).toBeVisible();
        });
      }

      test('that you can navigate to activity page', async ({ homePage }) => {
        await homePage.clickActivityTab();
        const noActivityText = homePage.page.getByText('No activity yet');
        // Account has activity to make sure we don't see label
        await test.expect(noActivityText).not.toBeVisible();
        test.expect(homePage.page.url()).toContain('/activity');
      });
    });
  }
});
