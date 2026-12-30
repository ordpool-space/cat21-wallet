import { type BrowserContext, type Page, expect } from '@playwright/test';
import { passTime } from '@tests/fixtures/close-once-answered';
import {
  readChangedFee,
  readReview,
  readSendRequest,
  shownBtc,
  shownSats,
  textOf,
} from '@tests/fixtures/shown-send';
import { singlePresses } from '@tests/fixtures/single-presses';
import { expectInView } from '@tests/fixtures/window-sizes';
import {
  RECIPIENT,
  mockPlainSendAccount,
  openSendRequest,
  paidFee,
  paymentCoin,
  readTransaction,
} from '@tests/mocks/mock-plain-send-account';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

import { test } from '../../fixtures/fixtures';
import type { HomePage } from '../../page-object-models/home.page';
import type { SendPage } from '../../page-object-models/send.page';

/**
 * A plain send while the network's fee rates cannot be loaded, or are older
 * than ten minutes: no fee can be chosen, the screen says why and asks again
 * by itself. A fee on the review page or in a request's window is valid for ten
 * minutes; after that the send is calculated again and approved again.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

const optionsLine = 'The current fee rates could not be loaded. This window tries again by itself.';
const typedLine =
  'The current fee rates could not be loaded, so a custom fee cannot be checked. Try again in a moment.';

const ratesChangedLine =
  'The fee rates changed, so the fee was calculated again. Check it and approve again.';
const higherRates = {
  ...preciseFeesFixture(),
  fastestFee: 20,
  halfHourFee: 12,
  hourFee: 5,
};

// Signing in and the coin scan each take a while on a busy machine.
test.setTimeout(60_000);

async function capture(target: Page, name: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await target.setViewportSize({ width: 390, height: 640 });
  // The window's entrance animations do not run on the clock the spec moves; this is their end.
  await target.addStyleTag({ content: '* { opacity: 1 !important }' });
  await target.screenshot({ path: path.join(OUT_DIR, `${name}.png`), animations: 'disabled' });
}

/** Fee rates that can fail, and that can be other ones: `answer` null is the account's own. */
async function mockFeeRates(context: BrowserContext, isDown: boolean) {
  const rates: { isDown: boolean; answer: object | null } = { isDown, answer: null };
  await context.route('**/v1/fees/precise', async route => {
    if (!rates.isDown && rates.answer) return route.fulfill({ json: rates.answer });
    if (!rates.isDown) return route.fallback();
    // The screens are open while the request is under way.
    await new Promise(resolve => setTimeout(resolve, 1_000));
    await route.fulfill({ status: 503, body: 'down' });
  });
  return rates;
}

async function openFeePage(homePage: HomePage, sendPage: SendPage) {
  await homePage.sendButton.click();
  await sendPage.selectBtcAndGoToSendForm();
  await sendPage.waitForSendPageReady();
  await expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
  await sendPage.recipientInput.fill(RECIPIENT);
  await sendPage.amountInput.fill('0.00070000');
  await sendPage.previewSendTxButton.click();
}

test('the send form offers no fee while the rates are too old, and offers them when new ones arrive', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  homePage,
  sendPage,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  const rates = await mockFeeRates(context, false);
  await context.clock.install();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openFeePage(homePage, sendPage);
  await expect(sendPage.feesListItem).toHaveCount(3);

  rates.isDown = true;
  await passTime(page, '10:01');
  await expect(page.getByText(optionsLine)).toBeVisible({ timeout: 15_000 });
  await expect(sendPage.feesListItem).toHaveCount(0);
  await capture(page, 'send-rates-not-loaded');
  await page.getByTestId('tab-custom').click();
  await page.getByTestId(ActivitySelectors.TransactionActionFeeInput).fill('151');
  await expect(page.getByText(typedLine)).toBeVisible();
  await capture(page, 'send-custom-rate-not-checked');
  await sendPage.previewSendTxButton.click();
  await expect(page.getByText(typedLine)).toBeVisible();
  await expect(sendPage.confirmationDetails).toHaveCount(0);

  rates.isDown = false;
  await passTime(page, 16_000);
  await expect(page.getByText(typedLine)).toHaveCount(0);
  await expect(page.getByText('Fee is too high')).toBeVisible();
  await page.getByTestId('tab-recommended').click();
  await expect(sendPage.feesListItem).toHaveCount(3);
});

test('a reviewed send posts the reviewed transaction when coins and rates changed since', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  homePage,
  sendPage,
}) => {
  const reviewed = paymentCoin('a1', 100_000);
  const coins = [reviewed];
  const sent = await mockPlainSendAccount(context, coins);
  const rates = await mockFeeRates(context, false);
  await context.clock.install();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openFeePage(homePage, sendPage);
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  await expect(sendPage.confirmationDetails).toBeVisible();
  const reviewText = await textOf(sendPage.confirmationDetails);
  const review = await readReview(page);

  coins.splice(0, 1, paymentCoin('b2', 90_000), paymentCoin('c3', 80_000));
  rates.isDown = true;
  await passTime(page, '09:00');
  await expect(sendPage.confirmationDetails).toBeVisible();
  expect(await textOf(sendPage.confirmationDetails)).toBe(reviewText);
  await sendPage.clickInfoCardButton();
  await expect.poll(() => sent.length).toBe(1);
  expect(readTransaction(sent[0]).inputs).toEqual([`${reviewed.txid}:${reviewed.vout}`]);
  const fee = paidFee(sent[0], [reviewed]);
  expect(review).toMatchObject({ fee: shownSats(fee), totalSpend: shownSats(70_000 + fee) });
});

test('a reviewed send older than ten minutes is shown at the present rates first', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  homePage,
  sendPage,
}) => {
  const coins = [paymentCoin('a1', 100_000)];
  const sent = await mockPlainSendAccount(context, coins);
  const rates = await mockFeeRates(context, false);
  await context.clock.install();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openFeePage(homePage, sendPage);
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  await expect(sendPage.confirmationDetails).toContainText('Chosen rate: 3.01 sat/vB');

  // Without the present rates the fee page says so, in place of the review.
  rates.isDown = true;
  await passTime(page, '10:01');
  await sendPage.clickInfoCardButton();
  await expect(page.getByText(optionsLine)).toBeVisible({ timeout: 15_000 });
  expect(sent).toEqual([]);

  rates.isDown = false;
  await passTime(page, 16_000);
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  await expect(sendPage.confirmationDetails).toContainText('Chosen rate: 3.01 sat/vB');
  rates.answer = higherRates;
  const answered = page.waitForResponse('**/v1/fees/precise');
  await passTime(page, '10:01');
  await answered;
  await sendPage.clickInfoCardButton();
  await expect(sendPage.confirmationDetails).toContainText('Chosen rate: 20 sat/vB');
  await expect(page.getByRole('alert')).toHaveText(ratesChangedLine);
  expect(sent).toEqual([]);
  await expectInView(
    page.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsFee),
    page.getByRole('alert'),
    sendPage.infoCardButton
  );
  await sendPage.seeToEndOfReview();
  await expect(sendPage.infoCardButton).toBeEnabled();
  await expect(sendPage.infoCardButton).toBeInViewport({ ratio: 1 });
  await capture(page, 'review-send-rates-changed');

  const { fee } = await readReview(page);
  await sendPage.clickInfoCardButton();
  await expect.poll(() => sent.length).toBe(1);
  expect(fee).toBe(shownSats(paidFee(sent[0], coins)));
});

for (const { name, press } of singlePresses) {
  test(`${name} on a review older than ten minutes sends nothing, a new press does`, async ({
    context,
    page,
    extensionId,
    onboardingPage,
    homePage,
    sendPage,
  }) => {
    const sent = await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
    const rates = await mockFeeRates(context, false);
    await context.clock.install();
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await openFeePage(homePage, sendPage);
    await sendPage.feesListItem.filter({ hasText: 'High' }).click();
    await sendPage.seeToEndOfReview();
    await expect(sendPage.infoCardButton).toBeEnabled();
    rates.answer = higherRates;
    const answered = page.waitForResponse('**/v1/fees/precise');
    await passTime(page, '10:01');
    await answered;

    await press({
      button: sendPage.infoCardButton,
      changedLine: ratesChangedLine,
      seeToEnd: () => sendPage.seeToEndOfReview(),
    });
    await expect(page.getByRole('alert')).toHaveText(ratesChangedLine);
    await sendPage.seeToEndOfReview();
    await expect(sendPage.infoCardButton).toBeEnabled();
    expect(sent).toEqual([]);

    await sendPage.infoCardButton.press('Enter');
    await expect.poll(() => sent.length).toBe(1);
  });
}

test("a site's send request waits for the rates, and again when they become too old", async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const coins = [paymentCoin('a1', 100_000)];
  const sent = await mockPlainSendAccount(context, coins);
  const rates = await mockFeeRates(context, true);
  await context.clock.install();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const { popup, approve, answer, close, seeToEnd } = await openSendRequest(context, page, 20_000);
  await popup.setViewportSize({ width: 390, height: 640 });
  await expect(popup.getByText(optionsLine)).toBeVisible({ timeout: 20_000 });
  await expect(approve).toHaveCount(0);
  await capture(popup, 'site-request-rates-not-loaded');

  rates.isDown = false;
  await passTime(popup, 16_000);
  await expect(approve).toBeVisible();
  await expect(popup.getByText(optionsLine)).toHaveCount(0);
  const feeRow = popup.getByRole('button').filter({ hasText: 'sats/vB' });
  const shownFee = await textOf(feeRow);
  await seeToEnd();
  await expect(approve).toBeEnabled();
  // The shown fee is valid for ten minutes, also when the rates are too old before that.
  rates.isDown = true;
  await passTime(popup, '09:30');
  await expect(approve).toBeEnabled();
  await expect(popup.getByText(optionsLine)).toHaveCount(0);

  await passTime(popup, '01:00');
  await expect(popup.getByText(optionsLine)).toBeVisible({ timeout: 15_000 });
  await expect(approve).toBeDisabled();
  expect(await textOf(feeRow)).toBe(shownFee);
  await capture(popup, 'site-request-rates-too-old');

  // The rates that come after the outage are other ones.
  rates.isDown = false;
  rates.answer = higherRates;
  await passTime(popup, 16_000);
  await seeToEnd();
  await expect(approve).toBeEnabled();
  expect(await textOf(feeRow)).toBe(shownFee);
  await approve.click();
  await expect(popup.getByRole('alert')).toHaveText(ratesChangedLine);
  await expect(feeRow).toContainText('12 sats/vB');
  expect(sent).toEqual([]);
  await expectInView(
    popup.getByTestId(SendCryptoAssetSelectors.ChangedFee),
    popup.getByRole('alert'),
    approve
  );
  await capture(popup, 'site-request-rates-changed');
  await seeToEnd();

  const { fee } = await readSendRequest(popup);
  expect(await readChangedFee(popup)).toEqual({ fee, chosenRate: 'Chosen rate: 12 sat/vB' });
  await approve.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(fee).toBe(shownBtc(paidFee(sent[0], coins)));
  expect(await answer).toMatchObject({ result: { txid: readTransaction(sent[0]).txid } });
  await close();
});

/** The window's reads of the browser's storage fail from here on. */
async function failStorageReads(page: Page) {
  const read = await page.evaluate(() => {
    chrome.storage.local.get = () => Promise.reject(new Error('IO error'));
    return chrome.storage.local.get('any').then(
      () => 'answered',
      () => 'failed'
    );
  });
  expect(read).toBe('failed');
}
const nothingSignedLine =
  'The wallet could not read its own state, so nothing was signed. Try again.';

test('the fee page says why nothing was signed, and stays', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  homePage,
  sendPage,
}) => {
  const sent = await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openFeePage(homePage, sendPage);
  const highOption = sendPage.feesListItem.filter({ hasText: 'High' });
  await expect(highOption).toBeVisible();
  await failStorageReads(page);
  await highOption.click();
  const notice = page.getByRole('alert').filter({ hasText: nothingSignedLine });
  await expect(notice).toBeInViewport({ ratio: 1 });
  await capture(page, 'send-fee-page-nothing-signed');
  await expect(highOption).toBeVisible();
  await expect(sendPage.confirmationDetails).toBeHidden();
  expect(sent).toEqual([]);
});

test('the review page says why nothing was signed again, and stays', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  homePage,
  sendPage,
}) => {
  const sent = await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  const rates = await mockFeeRates(context, false);
  await context.clock.install();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openFeePage(homePage, sendPage);
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  await expect(sendPage.confirmationDetails).toContainText('Chosen rate: 3.01 sat/vB');
  rates.answer = higherRates;
  const answered = page.waitForResponse('**/v1/fees/precise');
  await passTime(page, '10:01');
  await answered;
  await failStorageReads(page);
  await sendPage.clickInfoCardButton();
  const notice = page.getByRole('alert').filter({ hasText: nothingSignedLine });
  await expect(notice).toBeInViewport({ ratio: 1 });
  await capture(page, 'send-review-page-nothing-signed');
  await expect(sendPage.confirmationDetails).toContainText('Chosen rate: 3.01 sat/vB');
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toBeHidden();
  expect(sent).toEqual([]);
});
