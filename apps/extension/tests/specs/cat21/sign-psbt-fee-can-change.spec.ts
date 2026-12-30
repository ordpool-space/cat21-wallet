import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { closeOnceAnswered, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { readToEnd } from '@tests/fixtures/confirm-signature';
import { requestReady } from '@tests/fixtures/request-ready';
import { openTestSite } from '@tests/fixtures/test-site';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

/** The window of a signPsbt request says beside the fee when others can still change it. */
test('a signPsbt request whose signature leaves the transaction open says so beside the fee', async ({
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
  await waitForOpenRequests(page, []);
  await openTestSite(page);

  const sighashType = btc.SigHash.ALL_ANYONECANPAY;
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
  tx.addOutputAddress(RECIPIENT, 70_000n);
  tx.addOutputAddress(PAYMENT_ADDRESS, 29_500n);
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
  await popup.setViewportSize({ width: 390, height: 760 });
  const sentence = popup.getByTestId(SendCryptoAssetSelectors.PsbtFeeCanChange);
  await expect(sentence).toHaveText(
    'Others can still change this transaction, so the final fee can be different.',
    requestReady
  );
  await readToEnd(popup);
  await expect(sentence).toBeInViewport({ ratio: 1 });
  await expect(popup.getByTestId('sign-psbt-confirm-button')).toBeEnabled();
  fs.mkdirSync(outDir, { recursive: true });
  // The end of the window's entrance animations.
  await popup.addStyleTag({ content: '* { opacity: 1 !important }' });
  await popup.screenshot({
    path: path.join(outDir, 'sign-fee-can-change.png'),
    animations: 'disabled',
  });
  await closeOnceAnswered(popup);
  expect(await answer).toHaveProperty('error');
});
