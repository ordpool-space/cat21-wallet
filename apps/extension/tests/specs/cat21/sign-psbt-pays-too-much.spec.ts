import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { closeOnceAnswered, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { confirmSignature, readToEnd } from '@tests/fixtures/confirm-signature';
import { requestReady } from '@tests/fixtures/request-ready';
import { openTestSite } from '@tests/fixtures/test-site';
import {
  PAYMENT_ADDRESS,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { connectSite } from '../../fixtures/connected-site';
import { test as base } from '../../fixtures/fixtures';

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

const widths = [360, 390];

/** Pictures at every width of what `check` finds, which stands there before and after each. */
async function capture(popup: Page, name: string, check: () => Promise<void>) {
  fs.mkdirSync(outDir, { recursive: true });
  // The end of the window's entrance animations.
  await popup.addStyleTag({ content: '* { opacity: 1 !important }' });
  for (const width of widths) {
    await popup.setViewportSize({ width, height: 760 });
    await check();
    const file = path.join(outDir, `${name}-${width}.png`);
    await popup.screenshot({ path: file, animations: 'disabled' });
    await check();
  }
}

interface SiteRequest {
  popup: Page;
  answer: Promise<unknown>;
}

/** A site asks to sign for a coin of 546 sats in a transaction that pays 92 000. */
const test = base.extend<{ askToSign(sighashType: btc.SigHash): Promise<SiteRequest> }>({
  async askToSign({ context, extensionId, onboardingPage, page }, use) {
    await use(async sighashType => {
      const coin = paymentCoin('a1', 546);
      await mockPlainSendAccount(context, [coin]);
      await page.goto(`chrome-extension://${extensionId}/index.html`);
      await onboardingPage.signInWithTestAccount(extensionId);
      await connectSite(context);
      await waitForOpenRequests(page, []);
      await openTestSite(page);

      const tx = new btc.Transaction();
      tx.addInput({
        txid: hexToBytes(coin.txid),
        index: coin.vout,
        witnessUtxo: {
          script: btc.OutScript.encode(btc.Address().decode(PAYMENT_ADDRESS)),
          amount: BigInt(coin.value),
        },
        sighashType,
      });
      tx.addOutputAddress(PAYMENT_ADDRESS, 92_000n);
      const request = JSON.stringify({
        hex: bytesToHex(tx.toPSBT()),
        network: 'mainnet',
        allowedSighash: [sighashType],
      });
      const popupOpens = context.waitForEvent('page');
      const answer = page.evaluate(
        `window.LeatherProvider.request('signPsbt', ${request}).catch(error => error)`
      );
      const popup = await popupOpens;
      await popup.evaluate(() => {
        window.close = () => undefined;
      });
      return { popup, answer };
    });
  },
});

test('a signPsbt request that pays out more than its coins hold is refused', async ({
  askToSign,
}) => {
  test.slow();
  const { popup, answer } = await askToSign(btc.SigHash.ALL);
  const refusal = popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal);
  await capture(popup, 'sign-pays-too-much', async () => {
    await expect(refusal).toContainText(
      'This request pays out more than its coins hold, so nothing was signed.',
      requestReady
    );
    await expect(refusal).toBeInViewport({ ratio: 1 });
    await expect(popup.getByTestId('sign-psbt-confirm-button')).toBeDisabled();
    await expect(popup.getByText('Transaction fee')).toHaveCount(0);
  });
  await popup.getByRole('button', { name: 'Cancel' }).click();
  expect(await answer).toHaveProperty(
    'error.message',
    'The wallet returned no signature for this request.'
  );
  await closeOnceAnswered(popup);
});

test('a signPsbt request for a sale above the value of its coin is signed, with no figure for the fee', async ({
  askToSign,
}) => {
  test.slow();
  const { popup, answer } = await askToSign(btc.SigHash.SINGLE_ANYONECANPAY);
  const sentence = popup.getByTestId(SendCryptoAssetSelectors.PsbtFeeCanChange);
  const heading = popup.getByText('Transaction fee', { exact: true });
  await readToEnd(popup);
  await capture(popup, 'sign-sale-above-the-coin', async () => {
    await expect(sentence).toHaveText(
      'Others can still change this transaction, so the final fee can be different.',
      requestReady
    );
    await sentence.scrollIntoViewIfNeeded();
    await expect(sentence).toBeInViewport({ ratio: 1 });
    // The line of the heading is where the figure stands.
    await expect(heading.locator('..')).toHaveText('Transaction fee');
  });
  await confirmSignature(popup);
  expect(await answer).toHaveProperty('result.hex');
  await closeOnceAnswered(popup);
});
