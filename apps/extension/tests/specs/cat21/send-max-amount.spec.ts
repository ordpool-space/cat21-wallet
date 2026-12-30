import { type Page, expect } from '@playwright/test';
import { readReview, shownSats, textOf } from '@tests/fixtures/shown-send';
import {
  RECIPIENT,
  mockPlainSendAccount,
  paidFee,
  paymentCoin,
  readTransaction,
} from '@tests/mocks/mock-plain-send-account';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';
import type { HomePage } from '../../page-object-models/home.page';
import type { SendPage } from '../../page-object-models/send.page';

/**
 * Sending everything: the amount at the top of the fee page is the amount of
 * the transaction at the chosen rate, which the review page reads from the
 * transaction itself.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

const standardLine = 'Amount at the standard fee rate. The fee you choose changes it.';
const chosenLine = 'Amount at the chosen fee rate.';

// Several trips between the fee page and the review page.
test.setTimeout(90_000);

async function capture(target: Page, name: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await target.setViewportSize({ width: 390, height: 640 });
  await target.screenshot({ path: path.join(OUT_DIR, `${name}.png`), animations: 'disabled' });
}

async function openFeePage(
  homePage: HomePage,
  sendPage: SendPage,
  fillAmount: () => Promise<void>
) {
  await homePage.sendButton.click();
  await sendPage.selectBtcAndGoToSendForm();
  await sendPage.waitForSendPageReady();
  await expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
  await sendPage.recipientInput.fill(RECIPIENT);
  await fillAmount();
  await sendPage.previewSendTxButton.click();
  await expect(sendPage.feesListItem).toHaveCount(3);
}

/** The amount the review page reads from the transaction, in BTC like the page before it. */
async function reviewedAmount(sendPage: SendPage) {
  await expect(sendPage.confirmationDetails).toBeVisible();
  const { sending } = await readReview(sendPage.page);
  return Number(sending.replace(/\D/g, '')) / 1e8;
}

async function headline(page: Page) {
  const amount = await textOf(page.getByRole('heading', { level: 3 }));
  return Number(amount.replace(/\D/g, '')) / 1e8;
}

test('the amount at the top is the reviewed one for every rate, there and back', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  homePage,
  sendPage,
}) => {
  const coin = paymentCoin('a1', 100_000);
  const sent = await mockPlainSendAccount(context, [coin]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openFeePage(homePage, sendPage, () => sendPage.sendMaxButton.click());

  await expect(page.getByText(standardLine)).toBeVisible();
  const standardAmount = await headline(page);
  await capture(page, 'send-max-none-chosen');

  const reviewed = new Map<string, number>();
  for (const option of ['Low', 'Standard', 'High']) {
    await sendPage.feesListItem.filter({ hasText: option }).click();
    reviewed.set(option, await reviewedAmount(sendPage));
    await sendPage.goBack();
    // Back on the fee page the option is still the chosen one.
    await expect(page.getByText(chosenLine)).toBeVisible();
    expect(await headline(page)).toBe(reviewed.get(option));
  }
  await capture(page, 'send-max-high-chosen');
  expect(standardAmount).toBe(reviewed.get('Standard'));
  expect(new Set(reviewed.values()).size).toBe(3);

  await page.getByTestId('tab-custom').click();
  const rate = page.getByTestId(ActivitySelectors.TransactionActionFeeInput);
  await rate.fill('20');
  await expect(page.getByText(chosenLine)).toBeVisible();
  const customAmount = await headline(page);
  await capture(page, 'send-max-custom-rate');

  // A rate that is no choice: the amount at the standard rate again.
  for (const noChoice of ['', 'x', '0.01', '151']) {
    await rate.fill(noChoice);
    await expect(page.getByText(standardLine)).toBeVisible();
    expect(await headline(page)).toBe(standardAmount);
  }
  await sendPage.previewSendTxButton.click();
  await expect(page.getByText('Fee is too high')).toBeVisible();
  await capture(page, 'send-max-rate-too-high');

  await rate.fill('20');
  await expect(page.getByText('Fee is too high')).toHaveCount(0);
  await sendPage.previewSendTxButton.click();
  expect(await reviewedAmount(sendPage)).toBe(customAmount);
  const review = await readReview(page);
  await capture(page, 'send-max-review');
  await sendPage.clickInfoCardButton();
  await expect.poll(() => sent.length).toBe(1);
  const { outputs } = readTransaction(sent[0]);
  expect(outputs).toEqual([{ address: RECIPIENT, sats: Math.round(customAmount * 1e8) }]);
  // Everything is spent: the amount and the fee, and no change is left to mention.
  expect(review).toEqual({
    sending: shownSats(outputs[0].sats),
    fee: shownSats(paidFee(sent[0], [coin])),
    totalSpend: shownSats(100_000),
    chosenRate: 'Chosen rate: 20 sat/vB',
    droppedChange: null,
  });
});

test('a rate the coins do not cover shows the missing funds, no amount', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  homePage,
  sendPage,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 5_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openFeePage(homePage, sendPage, () => sendPage.sendMaxButton.click());

  await page.getByTestId('tab-custom').click();
  await page.getByTestId(ActivitySelectors.TransactionActionFeeInput).fill('100');
  await expect(page.getByText('Fee is too expensive for available bitcoin balance')).toBeVisible();
  await expect(page.getByRole('heading', { level: 3 })).toHaveCount(0);
  await capture(page, 'send-max-not-covered');
  await sendPage.previewSendTxButton.click();
  await expect(sendPage.confirmationDetails).toHaveCount(0);
});

test('a fixed amount stays the same for every rate', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  homePage,
  sendPage,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openFeePage(homePage, sendPage, () => sendPage.amountInput.fill('0.00070000'));

  await expect(page.getByText('will not affect your sending amount')).toBeVisible();
  expect(await headline(page)).toBe(0.0007);
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  expect(await reviewedAmount(sendPage)).toBe(0.0007);
  await sendPage.goBack();
  await expect(sendPage.feesListItem).toHaveCount(3);
  expect(await headline(page)).toBe(0.0007);
  await expect(page.getByText(chosenLine)).toHaveCount(0);
});
