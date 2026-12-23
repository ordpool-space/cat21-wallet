// HACK -- Cat21: a plain send pays from the payment (native segwit) address and
// never from the ordinals (taproot) one. The tests hold that rule; upstream
// combines both. The transaction that is signed is read, not the window alone.
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_1_TAPROOT_ADDRESS,
  TEST_ACCOUNT_2_TAPROOT_ADDRESS,
} from '@tests/mocks/constants';
import { mockPlainSendAccount, readOnlyPosted } from '@tests/mocks/mock-plain-send-account';
import type { SendPage } from '@tests/page-object-models/send.page';

import { BtcFeeType } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';

const taprootUtxo = {
  txid: 'aa11bb22cc33dd44ee55ff6677889900aabbccddeeff00112233445566778899',
  vout: 0,
  value: 100_000,
  height: 810200,
  address: TEST_ACCOUNT_1_TAPROOT_ADDRESS,
  inscribed: false,
};

const nativeSegwitUtxo = {
  txid: 'bb22cc33dd44ee55ff6677889900aabbccddeeff00112233445566778899aa11',
  vout: 1,
  value: 200_000,
  height: 810200,
  address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  inscribed: false,
};

const recipient = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const paymentOutpoint = `${nativeSegwitUtxo.txid}:${nativeSegwitUtxo.vout}`;

test.describe('send btc send max with mixed utxos', () => {
  test.setTimeout(60_000);
  let sent: string[];

  test.beforeEach(
    async ({ context, extensionId, globalPage, homePage, onboardingPage, sendPage }) => {
      sent = await mockPlainSendAccount(context, [taprootUtxo, nativeSegwitUtxo]);
      await globalPage.gotoNakedRoot(extensionId);
      await onboardingPage.signInWithTestAccount(extensionId);
      await homePage.sendButton.click();
      await sendPage.selectBtcAndGoToSendForm();
      await sendPage.waitForSendPageReady();
      await test.expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
    }
  );

  /** Sends at the standard rate, the one the form's amount is for. */
  async function sendAtStandardRate(sendPage: SendPage) {
    await sendPage.previewSendTxButton.click();
    await sendPage.feesListItem.filter({ hasText: BtcFeeType.Standard }).click();
    await sendPage.clickInfoCardButton();
    return readOnlyPosted(sent);
  }

  test('that send max fills and sends what the payment coin leaves after the fee', async ({
    sendPage,
  }) => {
    await sendPage.recipientInput.fill(recipient);
    await sendPage.recipientInput.blur();
    await sendPage.sendMaxButton.click();
    await test.expect(sendPage.amountInput).toHaveValue('0.00199801');

    const { inputs, outputs } = await sendAtStandardRate(sendPage);
    test.expect(inputs).toEqual([paymentOutpoint]);
    test.expect(outputs).toEqual([{ address: recipient, sats: 199_801 }]);
  });

  test('that send max recalculates when recipient address type changes', async ({ sendPage }) => {
    await sendPage.recipientInput.fill(recipient);
    await sendPage.recipientInput.blur();
    await sendPage.sendMaxButton.click();
    await test.expect(sendPage.amountInput).toHaveValue('0.00199801');

    await sendPage.recipientInput.clear();
    await sendPage.recipientInput.fill(TEST_ACCOUNT_2_TAPROOT_ADDRESS);
    await sendPage.recipientInput.blur();
    await test.expect(sendPage.amountInput).toHaveValue('0.00199779');

    const { inputs, outputs } = await sendAtStandardRate(sendPage);
    test.expect(inputs).toEqual([paymentOutpoint]);
    test.expect(outputs).toEqual([{ address: TEST_ACCOUNT_2_TAPROOT_ADDRESS, sats: 199_779 }]);
  });
});
