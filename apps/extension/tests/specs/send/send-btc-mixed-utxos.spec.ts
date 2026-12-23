// HACK -- Cat21: a plain send pays from the payment (native segwit) address and
// never from the ordinals (taproot) one. The tests hold that rule; upstream
// combines both. The transaction that is signed is read, not the window alone.
import { mockNativeSegwitUtxo, mockTaprootUtxo } from '@tests/mocks/mock-mixed-utxos';
import {
  mockPlainSendAccount,
  paidFee,
  readOnlyPosted,
} from '@tests/mocks/mock-plain-send-account';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { BtcFeeType } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';

const recipient = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

// 300,000 sats on the ordinals address and 200,000 on the payment address, with
// nothing on either coin.
const coins = [mockTaprootUtxo, mockNativeSegwitUtxo].map(coin => ({
  ...coin,
  value: Number(coin.value),
  inscribed: false,
}));
const paymentOutpoint = `${mockNativeSegwitUtxo.txid}:${mockNativeSegwitUtxo.vout}`;

test.describe('send btc with mixed utxos', () => {
  test.setTimeout(60_000);
  let sent: string[];

  test.beforeEach(
    async ({ context, extensionId, globalPage, homePage, onboardingPage, sendPage }) => {
      sent = await mockPlainSendAccount(context, coins);
      await globalPage.gotoNakedRoot(extensionId);
      await onboardingPage.signInWithTestAccount(extensionId);
      await homePage.sendButton.click();
      await sendPage.selectBtcAndGoToSendForm();
      await test.expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
    }
  );

  test('that an amount only both address types together cover is not sent', async ({
    sendPage,
  }) => {
    // 0.004 BTC = 400,000 sats: more than either coin, less than both.
    await sendPage.amountInput.fill('0.004');
    await sendPage.recipientInput.fill(recipient);
    await sendPage.recipientInput.blur();
    await sendPage.previewSendTxButton.click();

    await test.expect(sendPage.amountInputErrorLabel).toContainText('Insufficient funds');
    await test.expect(sendPage.feesListItem).toHaveCount(0);
    test.expect(sent).toEqual([]);
  });

  test('that send max spends the payment coin and leaves the taproot coin', async ({
    sendPage,
  }) => {
    await sendPage.recipientInput.fill(recipient);
    await sendPage.sendMaxButton.click();
    await test.expect(sendPage.amountInput).toHaveValue('0.00199801');

    await sendPage.previewSendTxButton.click();
    await sendPage.feesListItem.filter({ hasText: BtcFeeType.Low }).click();
    await test.expect(sendPage.confirmationDetails).toBeVisible();
    await sendPage.clickInfoCardButton();

    const { inputs, outputs } = await readOnlyPosted(sent);
    test.expect(inputs).toEqual([paymentOutpoint]);
    test.expect(outputs).toEqual([{ address: recipient, sats: 199_905 }]);
  });

  test('that the fees are those of the payment coin alone', async ({ sendPage }) => {
    await sendPage.amountInput.fill('0.0015');
    await sendPage.recipientInput.fill(recipient);
    await sendPage.recipientInput.blur();
    await sendPage.previewSendTxButton.click();

    const lowFee = sendPage.feesListItem.filter({ hasText: BtcFeeType.Low });
    await test.expect(lowFee).toBeVisible();

    const lowFeeValue = await lowFee
      .getByTestId(SharedComponentsSelectors.FeesListItemFeeValue)
      .innerText();

    await lowFee.click();
    await sendPage.clickInfoCardButton();

    const { inputs } = await readOnlyPosted(sent);
    test.expect(inputs).toEqual([paymentOutpoint]);
    test.expect(lowFeeValue).toContain((paidFee(sent[0], coins) / 1e8).toFixed(8));
  });

  test('that shows insufficient funds when amount exceeds combined balance', async ({
    sendPage,
  }) => {
    // Total is 500,000 sats (0.005 BTC). Sending 0.006 BTC should fail.
    await sendPage.amountInput.fill('0.006');
    await sendPage.recipientInput.fill(recipient);
    await sendPage.previewSendTxButton.click();

    await test.expect(sendPage.amountInputErrorLabel).toContainText('Insufficient funds');
    test.expect(sent).toEqual([]);
  });
});
