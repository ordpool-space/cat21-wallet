import { type Locator, type Page, expect } from '@playwright/test';
import { requestReady } from '@tests/fixtures/request-ready';
import {
  droppedChangeLine,
  feeOfOption,
  readReview,
  readSendRequest,
  shownBtc,
  shownSats,
  textOf,
} from '@tests/fixtures/shown-send';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  openSendRequest,
  paidFee,
  paymentCoin,
  readTransaction,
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
test.setTimeout(90_000);

async function capture(
  target: Page,
  name: string,
  button: Locator,
  line: Locator,
  seeToEnd?: () => Promise<void>
) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await target.setViewportSize({ width: 390, height: 640 });
  // The parts of a request's window fade in; this is their end.
  await target.addStyleTag({ content: '* { opacity: 1 !important }' });
  // The lines are longer at this width, so their end is seen at it.
  await seeToEnd?.();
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
const FEE_AT_RATE = { high: 425, standard: 256 };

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
    const optionFee = await feeOfOption(highOption);
    await highOption.click();
    const details = sendPage.confirmationDetails;
    await expect(details).toBeVisible();
    await sendPage.seeToEndOfReview();
    await capture(
      page,
      `review-send-${shot}`,
      sendPage.infoCardButton,
      details.getByText('Fee', { exact: true })
    );
    const recipientText = await textOf(sendPage.confirmationDetailsRecipient);
    const review = await readReview(page);
    await sendPage.clickInfoCardButton();
    await expect.poll(() => sent.length).toBe(1);

    const fee = paidFeeOf(sent[0], amountSats, changeOutputs);
    expect(recipientText.replaceAll(' ', '')).toBe(`To${RECIPIENT}`);
    expect(review).toEqual({
      sending: shownSats(amountSats),
      fee: shownSats(fee),
      // What the account spends: the amount and the fee.
      totalSpend: shownSats(amountSats + fee),
      chosenRate: 'Chosen rate: 3.01 sat/vB',
      droppedChange: droppedChangeLine(fee - FEE_AT_RATE.high),
    });
    if (changeOutputs === 1) expect(fee).toBe(FEE_AT_RATE.high);
    expect(optionFee).toBe(shownBtc(fee));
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

    const { popup, approve, answer, close, seeToEnd } = await openSendRequest(
      context,
      page,
      amountSats
    );
    await expect(approve).toBeVisible(requestReady);
    await expect(
      popup.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutAsset).first()
    ).toBeVisible();
    const feeRow = popup.getByRole('button').filter({ hasText: 'sats/vB' });
    await capture(popup, `site-request-${shot}`, approve, feeRow, seeToEnd);
    const request = await readSendRequest(popup);
    await seeToEnd();
    await approve.click();
    await expect.poll(() => sent.length).toBe(1);

    const fee = paidFeeOf(sent[0], amountSats, changeOutputs);
    expect(request).toEqual({
      sending: `${amountSats / 1e8} BTC`,
      fee: shownBtc(fee),
      chosenRate: '1.81 sats/vB',
      droppedChange: droppedChangeLine(fee - FEE_AT_RATE.standard),
    });
    if (changeOutputs === 1) expect(fee).toBe(FEE_AT_RATE.standard);
    const { txid } = readTransaction(sent[0]);
    expect(await answer).toMatchObject({ jsonrpc: '2.0', result: { txid } });
    await close();
  });
}
