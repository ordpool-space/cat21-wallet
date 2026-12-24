import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { closeOnceAnswered } from '@tests/fixtures/close-once-answered';
import { readToEnd } from '@tests/fixtures/confirm-signature';
import { requestReady } from '@tests/fixtures/request-ready';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

/** The window of a signPsbt request warns of a very high fee and waits for its tick. */
for (const { name, areRatesKnown, warning } of [
  {
    name: 'with the present fee rates',
    areRatesKnown: true,
    warning:
      /^The fee is very high: 0\.01234567\sBTC.*, about [\d,]+ times what a fast confirmation costs right now\.$/u,
  },
  {
    name: 'without them',
    areRatesKnown: false,
    warning:
      /^The fee is very high: 0\.01234567\sBTC[^,]*\. The current fee rate could not be read\.$/u,
  },
]) {
  test(`a signPsbt request with a very high fee is signed with a tick, ${name}`, async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.slow();
    const coin = paymentCoin('a1', 1_334_567);
    await mockPlainSendAccount(context, [coin]);
    if (!areRatesKnown) {
      await context.route('**/v1/fees/precise', route => route.fulfill({ status: 503, body: '' }));
    }
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.goto('localhost:3000', { waitUntil: 'networkidle' });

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
    tx.addOutputAddress(PAYMENT_ADDRESS, 30_000n);
    const request = JSON.stringify({ hex: bytesToHex(tx.toPSBT()), network: 'mainnet' });
    const popupOpens = context.waitForEvent('page');
    const answer = page.evaluate(
      `window.LeatherProvider.request('signPsbt', ${request}).catch(error => error)`
    );
    const popup = await popupOpens;
    await popup.evaluate(() => {
      window.close = () => undefined;
    });
    await popup.setViewportSize({ width: 390, height: 760 });
    const sentence = popup.getByTestId(SendCryptoAssetSelectors.PsbtHighFee);
    await expect(sentence).toHaveText(warning, requestReady);
    const box = popup.getByRole('checkbox', { name: 'I want to pay this fee.' });
    const confirm = popup.getByTestId('sign-psbt-confirm-button');
    await expect(box).not.toBeChecked();
    await popup
      .getByRole('region', { name: 'Transaction' })
      .evaluate(region => region.scrollTo({ top: region.scrollHeight }));
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtToRead)).toHaveText(
      'Tick the box above before you confirm.'
    );
    await expect(confirm).toBeDisabled();
    fs.mkdirSync(outDir, { recursive: true });
    // The end of the window's entrance animations.
    await popup.addStyleTag({ content: '* { opacity: 1 !important }' });
    await popup.screenshot({
      path: path.join(outDir, `sign-fee-very-high-${areRatesKnown ? 'rate' : 'no-rate'}.png`),
      animations: 'disabled',
    });
    await box.check();
    await readToEnd(popup);
    await confirm.click();
    expect(await answer).toHaveProperty('result.hex');
    await closeOnceAnswered(popup);
  });
}
