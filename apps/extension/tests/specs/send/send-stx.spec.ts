import { TEST_BNS_NAME, TEST_BNS_RESOLVED_ADDRESS } from '@tests/mocks/constants';
import { mockBnsV2NameLookup, mockBnsV2ZoneFileLookup } from '@tests/mocks/mock-stacks-bns';

import { test } from '../../fixtures/fixtures';

/* HACK -- Cat21: sending Stacks is not tested, this case looks up a name. */

// Those that can should be migrated to testnet tests
test.describe('send stx: tests on mainnet', () => {
  test.beforeEach(async ({ extensionId, globalPage, onboardingPage, homePage, sendPage }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    await homePage.sendButton.click();
    await sendPage.selectStxAndGoToSendForm();
  });

  test.describe('send form input fields', () => {
    test('that recipient address matches bns name', async ({ sendPage }) => {
      await mockBnsV2ZoneFileLookup(sendPage.page)({
        name: TEST_BNS_NAME,
        owner: TEST_BNS_RESOLVED_ADDRESS,
        btcAddress: 'unused-btc-address',
      });
      await mockBnsV2NameLookup(sendPage.page)({
        name: TEST_BNS_NAME.replace('.btc', ''),
        fullName: TEST_BNS_NAME,
        owner: TEST_BNS_RESOLVED_ADDRESS,
      });
      await sendPage.amountInput.fill('.0001');
      await sendPage.amountInput.blur();
      await sendPage.recipientSelectRecipientTypeDropdown.click();
      await sendPage.recipientSelectFieldBnsName.click();
      await sendPage.recipientInput.fill(TEST_BNS_NAME);
      await sendPage.recipientInput.blur();
      await sendPage.recipientBnsAddressLabel.waitFor();
      const bnsResolvedAddress = await sendPage.page
        .getByText(TEST_BNS_RESOLVED_ADDRESS)
        .innerText();

      test.expect(bnsResolvedAddress).toBeTruthy();
    });
  });
});
