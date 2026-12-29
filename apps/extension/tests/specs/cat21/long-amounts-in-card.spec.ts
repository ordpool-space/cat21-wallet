import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Locator, type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { measureAmounts } from '@tests/fixtures/amounts-in-card';
import { closeOnceAnswered, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { confirmSignature } from '@tests/fixtures/confirm-signature';
import { requestReady } from '@tests/fixtures/request-ready';
import { openTestSite } from '@tests/fixtures/test-site';
import { TEST_ACCOUNT_1_TAPROOT_ADDRESS } from '@tests/mocks/constants';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  coinAt,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/**
 * An amount of twelve digits with its value in dollars stays inside its card in a window of
 * 360 px: in the window that signs a request and on the pages of a send. Only a browser lays
 * the text out, so no unit test sees this. Every server is answered by a route.
 */

const long = 123_456_789_012;
const longText = '123 456 789 012 sats';
const longValue = '$73,176,542.55';
const narrow = { width: 360, height: 756 };

// Signing in and the scan of the coins each take a while.
test.setTimeout(120_000);

/** Twelve digits are on the screen with their dollars `count` times, and nothing is too wide. */
async function expectAmountsInCard(root: Locator, count: number) {
  const { shown, tooWide } = await measureAmounts(root);
  expect(shown.filter(text => text === longText).length).toBeGreaterThanOrEqual(count);
  expect(shown).toContain(longValue);
  expect(tooWide).toEqual([]);
}

interface Request {
  coinSats: number;
  outputs: [to: string, sats: number][];
  broadcast: boolean;
}

/** A site asks for the signature of a transaction that spends one payment coin. */
async function openRequest(
  context: BrowserContext,
  site: Page,
  { coinSats, outputs, broadcast }: Request
) {
  const { address, txid, value, vout } = coinAt(PAYMENT_ADDRESS, 'a1', coinSats);
  const tx = new btc.Transaction();
  tx.addInput({
    txid: hexToBytes(txid),
    index: vout,
    witnessUtxo: {
      script: btc.OutScript.encode(btc.Address().decode(address)),
      amount: BigInt(value),
    },
  });
  for (const [to, sats] of outputs) tx.addOutputAddress(to, BigInt(sats));
  await connectSite(context);
  await waitForOpenRequests(site, []);
  await openTestSite(site);
  const request = JSON.stringify({ hex: bytesToHex(tx.toPSBT()), network: 'mainnet', broadcast });
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.LeatherProvider.request('signPsbt', ${request}).catch(error => error)`
  );
  const popup = await popupOpens;
  await popup.evaluate(() => {
    window.close = () => undefined;
  });
  await popup.setViewportSize(narrow);
  return { answer, popup };
}

test('in the window that signs a request', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 3 * long)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const { answer, popup } = await openRequest(context, page, {
    coinSats: 3 * long,
    outputs: [
      [RECIPIENT, long],
      [TEST_ACCOUNT_1_TAPROOT_ADDRESS, long],
    ],
    broadcast: false,
  });
  const request = popup.getByRole('region', { name: 'Transaction' });
  await popup.getByText('See details').first().click(requestReady);
  const fee = popup.getByText('Transaction fee').locator('..');
  await expect(fee).toContainText(`(${longValue})`, requestReady);
  await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtReceive)).toContainText(
    `(${longValue})`
  );
  // What arrives at the ordinals address, both outputs and the fee.
  await expectAmountsInCard(request, 4);
  await closeOnceAnswered(popup);
  expect(await answer).toHaveProperty('error');
});

test('on the page after a request was sent', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  const coinSats = long + 251_000;
  const sent = await mockPlainSendAccount(context, [paymentCoin('a1', coinSats)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const { answer, popup } = await openRequest(context, page, {
    coinSats,
    outputs: [
      [RECIPIENT, long],
      [TEST_ACCOUNT_1_TAPROOT_ADDRESS, 250_000],
    ],
    broadcast: true,
  });
  await confirmSignature(popup);
  await expect(popup.getByRole('button', { name: 'Copy ID' })).toBeVisible(requestReady);
  expect(sent).toHaveLength(1);
  // The large one and "Sending".
  await expectAmountsInCard(popup.locator('body'), 2);
  expect(await answer).toHaveProperty('result');
  await closeOnceAnswered(popup);
});

test('on the review of a send and on the page after it', async ({
  context,
  extensionId,
  homePage,
  onboardingPage,
  page,
  sendPage,
}) => {
  const sent = await mockPlainSendAccount(context, [paymentCoin('a1', long + 1_000_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await homePage.sendButton.click();
  await sendPage.selectBtcAndGoToSendForm();
  await sendPage.waitForSendPageReady();
  await expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
  await sendPage.recipientInput.fill(RECIPIENT);
  await sendPage.amountInput.fill((long / 1e8).toFixed(8));
  await sendPage.previewSendTxButton.click();
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  await expect(sendPage.confirmationDetails).toBeVisible();
  await page.setViewportSize(narrow);
  await expect(sendPage.confirmationDetails).toContainText(`(${longValue})`);
  await expectAmountsInCard(sendPage.confirmationDetails, 2);

  await sendPage.clickInfoCardButton();
  await expect(page.getByRole('button', { name: 'Copy ID' })).toBeVisible();
  await expect(page.getByTestId(SharedComponentsSelectors.InfoCardAssetValue)).toBeVisible();
  expect(sent).toHaveLength(1);
  await expectAmountsInCard(page.locator('body'), 2);
});
