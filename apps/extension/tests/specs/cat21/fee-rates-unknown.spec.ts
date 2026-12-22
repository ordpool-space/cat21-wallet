import { type BrowserContext, type Page, expect } from '@playwright/test';
import {
  RECIPIENT,
  mockPlainSendAccount,
  openSendRequest,
  paidFee,
  paymentCoin,
  readTransaction,
  shownBtc,
  textOf,
} from '@tests/mocks/mock-plain-send-account';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';
import type { HomePage } from '../../page-object-models/home.page';
import type { SendPage } from '../../page-object-models/send.page';

/**
 * A plain send while the network's fee rates cannot be loaded, or are older
 * than ten minutes: no fee can be chosen, the screen says why and asks again
 * by itself. What was signed and reviewed before stays as it is.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

const optionsLine = 'The current fee rates could not be loaded. This window tries again by itself.';
const typedLine =
  'The current fee rates could not be loaded, so a custom fee cannot be checked. Try again in a moment.';

// Signing in and the coin scan each take a while on a busy machine.
test.setTimeout(60_000);

async function capture(target: Page, name: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await target.setViewportSize({ width: 390, height: 640 });
  // The window's entrance animations do not run on the clock the spec moves; this is their end.
  await target.addStyleTag({ content: '* { opacity: 1 !important; transform: none !important }' });
  await target.screenshot({ path: path.join(OUT_DIR, `${name}.png`), animations: 'disabled' });
}

/** Fee rates that can fail: the account's answer behind a switch. */
async function mockFeeRates(context: BrowserContext, isDown: boolean) {
  const rates = { isDown };
  await context.route('**/v1/fees/precise', async route => {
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
  await page.clock.fastForward('10:01');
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
  await page.clock.fastForward(16_000);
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

  coins.splice(0, 1, paymentCoin('b2', 90_000), paymentCoin('c3', 80_000));
  rates.isDown = true;
  await page.clock.fastForward('11:00');
  await expect(sendPage.confirmationDetails).toBeVisible();
  expect(await textOf(sendPage.confirmationDetails)).toBe(reviewText);
  await sendPage.clickInfoCardButton();
  await expect.poll(() => sent.length).toBe(1);
  expect(readTransaction(sent[0]).inputs).toEqual([`${reviewed.txid}:${reviewed.vout}`]);
  expect(reviewText).toContain(`Total spend ${shownBtc(70_000 + paidFee(sent[0], [reviewed]))}`);
});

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
  const { popup, approve, answer, close } = await openSendRequest(context, page, 20_000);
  await popup.setViewportSize({ width: 390, height: 640 });
  await expect(popup.getByText(optionsLine)).toBeVisible({ timeout: 20_000 });
  await expect(approve).toHaveCount(0);
  await capture(popup, 'site-request-rates-not-loaded');

  rates.isDown = false;
  await popup.clock.fastForward(16_000);
  await expect(approve).toBeVisible();
  await expect(popup.getByText(optionsLine)).toHaveCount(0);
  const feeRow = popup.getByRole('button').filter({ hasText: 'sats/vB' });
  const shownFee = await textOf(feeRow);

  rates.isDown = true;
  await popup.clock.fastForward('10:01');
  await expect(popup.getByText(optionsLine)).toBeVisible({ timeout: 15_000 });
  await expect(approve).toBeDisabled();
  expect(await textOf(feeRow)).toBe(shownFee);
  await capture(popup, 'site-request-rates-too-old');

  rates.isDown = false;
  await popup.clock.fastForward(16_000);
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(shownFee).toContain(shownBtc(paidFee(sent[0], coins)));
  expect(await answer).toMatchObject({ result: { txid: readTransaction(sent[0]).txid } });
  await close();
});
