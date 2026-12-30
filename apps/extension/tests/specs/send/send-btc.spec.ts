// HACK -- Cat21: this wallet is on mainnet, so the coins and the recipient are.
// Upstream: import { TEST_TESTNET_ACCOUNT_2_BTC_ADDRESS } from '@tests/mocks/constants';
import { RECIPIENT, mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { getDisplayerAddress, withNbsp } from '@tests/utils';

import { BtcFeeType } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';
import { shownSats } from '../../fixtures/shown-send';

test.describe('send btc', () => {
  /* HACK -- Cat21: the account has a coin on mainnet, and the form takes an
     amount once the coin is known. Upstream:
  test.beforeEach(
    async ({ extensionId, globalPage, homePage, onboardingPage, sendPage, networkPage }) => {
      await globalPage.setupAndUseApiCalls(extensionId);
      await onboardingPage.signInWithTestAccount(extensionId);
      await networkPage.selectTestnet();
      await homePage.sendButton.click();
      await sendPage.selectBtcAndGoToSendForm();
      await sendPage.waitForSendPageReady();
    }
  ); */
  test.setTimeout(60_000);

  test.beforeEach(
    async ({ context, extensionId, globalPage, homePage, onboardingPage, sendPage }) => {
      await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
      await globalPage.gotoNakedRoot(extensionId);
      await onboardingPage.signInWithTestAccount(extensionId);
      await homePage.sendButton.click();
      await sendPage.selectBtcAndGoToSendForm();
      await sendPage.waitForSendPageReady();
      await test.expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
    }
  );

  test.describe('btc send form', () => {
    test('that it shows preview of tx details to be confirmed', async ({ sendPage }) => {
      await sendPage.amountInput.fill('0.00006');
      await sendPage.recipientInput.fill(RECIPIENT);

      await sendPage.previewSendTxButton.click();
      await sendPage.feesListItem.filter({ hasText: BtcFeeType.Low }).click();

      const details = await sendPage.confirmationDetails.allInnerTexts();
      test.expect(details).toBeTruthy();
    });

    test('that recipient input is trimmed correctly', async ({ sendPage }) => {
      await sendPage.amountInput.fill('0.00006');
      await sendPage.recipientInput.fill(' ' + RECIPIENT + ' ');
      await sendPage.recipientInput.blur();
      await sendPage.page.waitForTimeout(1000);
      await sendPage.previewSendTxButton.click();
      await sendPage.feesListItem.filter({ hasText: BtcFeeType.Low }).click();

      const displayerAddress = await getDisplayerAddress(sendPage.confirmationDetailsRecipient);
      test.expect(displayerAddress).toEqual(RECIPIENT);
    });

    test('that asset value and recipient on preview match input', async ({ sendPage }) => {
      const amount = '0.00006';

      await sendPage.amountInput.fill(amount);
      await sendPage.recipientInput.fill(RECIPIENT);
      await sendPage.recipientInput.blur();
      await sendPage.page.waitForTimeout(1000);

      await sendPage.previewSendTxButton.click();
      await sendPage.feesListItem.filter({ hasText: BtcFeeType.Low }).click();

      const displayerAddress = await getDisplayerAddress(sendPage.confirmationDetailsRecipient);
      test.expect(displayerAddress).toEqual(RECIPIENT);

      const confirmationAssetValue = await sendPage.confirmationDetails
        .getByTestId(SharedComponentsSelectors.InfoCardAssetValue)
        .innerText();

      test.expect(confirmationAssetValue).toEqual(withNbsp('6 000 sats'));
    });

    test('that fee value on preview match chosen one', async ({ sendPage }) => {
      await sendPage.amountInput.fill('0.00006');
      await sendPage.recipientInput.fill(RECIPIENT);

      await sendPage.previewSendTxButton.click();

      const feeType = BtcFeeType.Standard;
      const fee = await sendPage.feesListItem
        .filter({ hasText: feeType })
        .getByTestId(SharedComponentsSelectors.FeesListItemFeeValue)
        .innerText();

      await sendPage.feesListItem.filter({ hasText: feeType }).click();

      const confirmationFee = await sendPage.confirmationDetails
        .getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsFee)
        .getByTestId(SharedComponentsSelectors.InfoCardRowValue)
        .innerText();

      const [sats = ''] = confirmationFee.split(' (');
      test
        .expect(fee)
        .toContain(shownSats(Number(sats.replace(/\D/g, ''))).replaceAll(' ', '\u00a0'));
    });
  });
});
