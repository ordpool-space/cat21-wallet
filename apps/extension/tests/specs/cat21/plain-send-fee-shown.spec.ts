import { type Locator, type Page, expect } from '@playwright/test';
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

async function capture(target: Page, name: string, button: Locator, line: Locator) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await target.setViewportSize({ width: 390, height: 640 });
  // The parts of a request's window fade in; this is their end.
  await target.addStyleTag({ content: '* { opacity: 1 !important; transform: none !important }' });
  await line.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await button.click({ trial: true });
  await target.screenshot({ path: path.join(OUT_DIR, `${name}.png`), animations: 'disabled' });
}

const cases = [
  { name: 'without a change output', shot: 'no-change', amountSats: 99_500, changeOutputs: 0 },
  { name: 'with a change output', shot: 'change', amountSats: 70_000, changeOutputs: 1 },
];
/** What the coin leaves after the amount and the fee at the rate, around the dust threshold. */
const remainders = [
  { left: 1, changeOutputs: 0 },
  { left: 293, changeOutputs: 0 },
  { left: 294, changeOutputs: 1 },
];
/**
 * One input and two outputs at the mocked rates, in sats: the "High" option of the send form and
 * the standard rate of a request. Each test compares them with the transaction it posts.
 */
const FEE_AT_RATE = { high: 424, standard: 255 };

function casesAt(feeAtRate: number) {
  return [
    ...cases,
    ...remainders.map(({ left, changeOutputs }) => ({
      name: `with ${left} sats left`,
      shot: `${left}-left`,
      amountSats: CLEAN_SATS - feeAtRate - left,
      changeOutputs,
    })),
  ];
}

/** What a screen says about change in the fee of the posted transaction, or null. */
function droppedChangeLine(fee: number, feeAtRate: number) {
  const dropped = fee - feeAtRate;
  if (dropped === 0) return null;
  const unit = dropped === 1 ? 'sat' : 'sats';
  return `This includes ${dropped} ${unit} of change that is too small to send back to you.`;
}
function shownDroppedChangeLine(text: string) {
  return /This includes [^.]*\./u.exec(text)?.[0] ?? null;
}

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

for (const { name, shot, amountSats, changeOutputs } of casesAt(FEE_AT_RATE.high)) {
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
    await capture(
      page,
      `review-send-${shot}`,
      sendPage.infoCardButton,
      details.getByText('Fee', { exact: true })
    );
    const recipientText = await textOf(sendPage.confirmationDetailsRecipient);
    const reviewText = await textOf(details);
    await sendPage.clickInfoCardButton();
    await expect.poll(() => sent.length).toBe(1);

    const fee = paidFeeOf(sent[0], amountSats, changeOutputs);
    expect(recipientText.replaceAll(' ', '')).toContain(RECIPIENT);
    expect(reviewText).toContain(`Sending ${shownBtc(amountSats)}`);
    // The total the account spends: the amount and the fee.
    expect(reviewText).toContain(`Total spend ${shownBtc(amountSats + fee)}`);
    expect(reviewText).toContain(`Fee ${shownBtc(fee)} Chosen rate: 3.01 sat/vB`);
    expect(shownDroppedChangeLine(reviewText)).toBe(droppedChangeLine(fee, FEE_AT_RATE.high));
    if (changeOutputs === 1) expect(fee).toBe(FEE_AT_RATE.high);
    expect(optionText).toContain(shownBtc(fee));
  });
}

for (const { name, shot, amountSats, changeOutputs } of casesAt(FEE_AT_RATE.standard)) {
  // A request opens only when the coins cover every option, and the high one is dearer than this.
  if (amountSats + FEE_AT_RATE.high > CLEAN_SATS) continue;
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
    const feeRow = popup.getByRole('button').filter({ hasText: 'sats/vB' });
    await capture(popup, `site-request-${shot}`, approve, feeRow);
    const requestText = await textOf(popup.locator('body'));
    await approve.click();
    await expect.poll(() => sent.length).toBe(1);

    const fee = paidFeeOf(sent[0], amountSats, changeOutputs);
    expect(requestText).toContain(shownBtc(fee));
    expect(shownDroppedChangeLine(requestText)).toBe(droppedChangeLine(fee, FEE_AT_RATE.standard));
    if (changeOutputs === 1) expect(fee).toBe(FEE_AT_RATE.standard);
    const { txid } = readTransaction(sent[0]);
    expect(await answer).toMatchObject({ jsonrpc: '2.0', result: { txid } });
    await close();
  });
}
