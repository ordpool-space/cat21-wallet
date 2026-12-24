import { type Page, expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { SendPage } from '@tests/page-object-models/send.page';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';

import { test } from '../../fixtures/fixtures';
import {
  type BroadcastCapture,
  ensureMinerWallet,
  fundCleanCoin,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitElectrsSynced,
} from './regtest-harness';

/**
 * Two sends of one wallet, reviewed side by side in two windows: each one
 * spends coins of its own, and both confirm. The second window is told when its
 * coin is in use, and its next send takes another one.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

/** Two sizes, so both windows choose the same coin whatever order the server lists them in. */
const COINS_BTC = [0.0005, 0.0006];
const AMOUNT_SATS = 20_000;
const COIN_IN_USE =
  'This coin is used by a transaction that is still waiting for a block, so nothing was sent. Try again once it is confirmed.';

/** Fills in a send at `feeRate` sat/vB in `page`, up to its review. */
async function reviewSend(page: Page, extensionId: string, recipient: string, feeRate: number) {
  const sendPage = new SendPage(page);
  await page.goto(`chrome-extension://${extensionId}/popup.html#/send/btc`);
  await expect(page.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn)).toHaveText('Continue');
  await sendPage.amountInput.fill((AMOUNT_SATS / 1e8).toFixed(8));
  await sendPage.recipientInput.fill(recipient);
  await sendPage.previewSendTxButton.click();
  await page.getByTestId('tab-custom').click();
  await page.getByTestId(ActivitySelectors.TransactionActionFeeInput).fill(`${feeRate}`);
  await sendPage.previewSendTxButton.click();
  await expect(sendPage.confirmationDetails).toBeVisible();
  return sendPage;
}

async function sentCount(capture: BroadcastCapture, count: number) {
  await expect.poll(() => capture.txids.length).toBe(count);
}

test('two sends reviewed side by side both confirm', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  test.setTimeout(240_000);
  ensureMinerWallet();
  const capture = newCapture();
  await installRegtestRoutes(context, capture);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
  await switchToRegtestNetwork(page, extensionId);
  const address = await readReceiveAddress(page, extensionId, 'btc');
  for (const coin of COINS_BTC) await fundCleanCoin(address, coin);
  const recipients = [newRegtestAddress('bech32'), newRegtestAddress('bech32')];

  const secondWindow = await context.newPage();
  const first = await reviewSend(page, extensionId, recipients[0], 1);
  const second = await reviewSend(secondWindow, extensionId, recipients[1], 20);

  await first.clickInfoCardButton();
  await sentCount(capture, 1);

  await second.clickInfoCardButton();
  await expect(secondWindow.getByText(COIN_IN_USE)).toBeVisible();
  expect(capture.txids).toHaveLength(1);

  await reviewSend(secondWindow, extensionId, recipients[1], 20);
  await second.clickInfoCardButton();
  await sentCount(capture, 2);

  mine(1);
  await waitElectrsSynced();
  const sent = [await getEsploraTx(capture.txids[0]), await getEsploraTx(capture.txids[1])];
  expect(sent.map(({ status }) => status.confirmed)).toEqual([true, true]);
  expect(sent.map(({ vout }) => [vout[0].scriptpubkey_address, vout[0].value])).toEqual(
    recipients.map(recipient => [recipient, AMOUNT_SATS])
  );
});
