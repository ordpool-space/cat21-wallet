import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { closeOnceAnswered } from '@tests/fixtures/close-once-answered';
import { readToEnd } from '@tests/fixtures/confirm-signature';
import { openTestSite } from '@tests/fixtures/test-site';
import { expectInView } from '@tests/fixtures/window-sizes';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/**
 * The window of a signPsbt request shows what the person sends above its
 * buttons, without scrolling, for a PSBT with a coin the wallet can sign.
 */
test('the first amount of a signPsbt request stands above the bar with the buttons', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  test.slow();
  const coin = paymentCoin('a1', 100_000);
  await mockPlainSendAccount(context, [coin]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await connectSite(context);
  await openTestSite(page);

  const tx = new btc.Transaction();
  tx.addInput({
    txid: hexToBytes(coin.txid),
    index: coin.vout,
    witnessUtxo: {
      script: btc.OutScript.encode(btc.Address().decode(PAYMENT_ADDRESS)),
      amount: BigInt(coin.value),
    },
  });
  tx.addOutputAddress(RECIPIENT, 70_000n);
  tx.addOutputAddress(PAYMENT_ADDRESS, 29_500n);
  const request = JSON.stringify({ hex: bytesToHex(tx.toPSBT()), network: 'mainnet' });
  const popupOpens = context.waitForEvent('page');
  const answer = page.evaluate(
    `window.LeatherProvider.request('signPsbt', ${request}).catch(error => error)`
  );
  const popup = await popupOpens;

  // What leaves: the recipient's 70 000 sats and the fee of 500.
  const amount = popup.getByText('0.000705 BTC').first();
  const confirm = popup.getByRole('button', { name: 'Confirm' });
  await expect(amount).toBeVisible({ timeout: 30_000 });
  // Everything is read, and Confirm waits for the end of the request.
  await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtToRead)).toHaveText(
    'Scroll down to see the whole request.',
    { timeout: 30_000 }
  );
  await expectInView(amount, confirm);
  await popup.setViewportSize({ width: 390, height: 600 });
  // The buttons stand on a bar with a space around them, so its top edge counts.
  const barTop = await confirm.evaluate(button => {
    let bar = button.parentElement;
    while (bar && getComputedStyle(bar).position === 'static') bar = bar.parentElement;
    if (!bar) throw new Error('The buttons stand on no bar');
    return bar.getBoundingClientRect().top;
  });
  const shown = await amount.boundingBox();
  if (!shown) throw new Error('The window lacks the amount');
  expect(shown.y + shown.height).toBeLessThanOrEqual(barTop);

  await readToEnd(popup);
  await closeOnceAnswered(popup);
  expect(await answer).toHaveProperty('error');
});
