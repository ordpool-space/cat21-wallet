import { type Page, expect } from '@playwright/test';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  openSendRequest,
  paidFee,
  paymentCoin,
  readTransaction,
  shownBtc,
  textOf,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';

/**
 * What the review screen of a plain send and a site's `sendTransfer` request
 * show is what the broadcast transaction does: the amount, the recipient and
 * the fee, which is what the inputs leave over. Change below the dust
 * threshold becomes no output, so it belongs to the fee. The coin carrying an
 * inscription is the larger one, which the coin selection would take first; it
 * is never an input.
 *
 * The coins, the ords' answers for them, the fee rates and the broadcast are
 * answered by routes; the transaction is the one the wallet signed and posted.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

const CLEAN_SATS = 100_000;
const cleanCoin = paymentCoin('a1', CLEAN_SATS);
const inscriptionCoin = paymentCoin('b2', 200_000, true);
const coins = [cleanCoin, inscriptionCoin];

// Signing in, the coin scan and the review each take a while on a busy machine.
test.setTimeout(60_000);

async function capture(target: Page, name: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await target.setViewportSize({ width: 390, height: 640 });
  await target.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
}

const cases = [
  { name: 'without a change output', amountSats: 99_500, changeOutputs: 0 },
  { name: 'with a change output', amountSats: 70_000, changeOutputs: 1 },
];

/** The fee the transaction pays, after checking where every sat of it goes. */
function paidFeeOf(hex: string, amountSats: number, changeOutputs: number) {
  const { inputs, outputs } = readTransaction(hex);
  expect(inputs).toEqual([`${cleanCoin.txid}:${cleanCoin.vout}`]);
  const [sent, ...change] = outputs;
  expect(sent).toEqual({ address: RECIPIENT, sats: amountSats });
  expect(change.map(output => output.address)).toEqual(
    Array.from({ length: changeOutputs }, () => PAYMENT_ADDRESS)
  );
  return paidFee(hex, coins);
}

for (const { name, amountSats, changeOutputs } of cases) {
  test(`the review screen of a send ${name} shows what the transaction pays`, async ({
    context,
    page,
    extensionId,
    onboardingPage,
    homePage,
    sendPage,
  }) => {
    const sent = await mockPlainSendAccount(context, coins);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await homePage.sendButton.click();
    await sendPage.selectBtcAndGoToSendForm();
    await sendPage.waitForSendPageReady();
    await expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
    await sendPage.recipientInput.fill(RECIPIENT);
    await sendPage.amountInput.fill((amountSats / 1e8).toFixed(8));
    await sendPage.previewSendTxButton.click();

    const highOption = sendPage.feesListItem.filter({ hasText: 'High' });
    const optionText = await textOf(highOption);
    await highOption.click();
    const details = sendPage.confirmationDetails;
    await expect(details).toBeVisible();
    await capture(page, `review-send-${changeOutputs === 0 ? 'no-change' : 'change'}`);
    const recipientText = await textOf(sendPage.confirmationDetailsRecipient);
    const reviewText = await textOf(details);
    await sendPage.clickInfoCardButton();
    await expect.poll(() => sent.length).toBe(1);

    const fee = paidFeeOf(sent[0], amountSats, changeOutputs);
    expect(recipientText.replaceAll(' ', '')).toContain(RECIPIENT);
    expect(reviewText).toContain(`Sending ${shownBtc(amountSats)}`);
    // The total the account spends: the amount and the fee.
    expect(reviewText).toContain(`Total spend ${shownBtc(amountSats + fee)}`);
    expect(optionText).toContain(shownBtc(fee));
  });

  test(`a site's send request ${name} shows what the transaction pays`, async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const sent = await mockPlainSendAccount(context, coins);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);

    const { popup, approve, answer, close } = await openSendRequest(context, page, amountSats);
    await expect(approve).toBeVisible({ timeout: 20_000 });
    await expect(
      popup.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutAsset).first()
    ).toBeVisible();
    await capture(popup, `site-request-${changeOutputs === 0 ? 'no-change' : 'change'}`);
    const requestText = await textOf(popup.locator('body'));
    await approve.click();
    await expect.poll(() => sent.length).toBe(1);

    const fee = paidFeeOf(sent[0], amountSats, changeOutputs);
    expect(requestText).toContain(shownBtc(fee));
    const { txid } = readTransaction(sent[0]);
    expect(await answer).toMatchObject({ jsonrpc: '2.0', result: { txid } });
    await close();
  });
}
