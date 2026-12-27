import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { closeOnceAnswered, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { readToEnd } from '@tests/fixtures/confirm-signature';
import { requestReady } from '@tests/fixtures/request-ready';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { sentTransaction } from '@tests/unit/esplora-tx-fetch';
import fs from 'node:fs';
import path from 'node:path';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

async function capture(popup: Page, name: string) {
  fs.mkdirSync(outDir, { recursive: true });
  // The end of the window's entrance animations.
  await popup.addStyleTag({ content: '* { opacity: 1 !important }' });
  await popup.screenshot({ path: path.join(outDir, `${name}.png`), animations: 'disabled' });
}

/** The window of a signPsbt request warns of a very high fee and waits for its tick. */
for (const { name, areRatesKnown, warning } of [
  {
    name: 'with the present fee rates',
    areRatesKnown: true,
    warning:
      /^The fee is very high: 0\.01234567\sBTC.*, about 2,907 times what a fast confirmation costs right now\.$/u,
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
    await connectSite(context);
    await waitForOpenRequests(page, []);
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
    await capture(popup, `sign-fee-very-high-${areRatesKnown ? 'rate' : 'no-rate'}`);
    await box.check();
    await readToEnd(popup);
    await confirm.click();
    expect(await answer).toHaveProperty('result.hex');
    await closeOnceAnswered(popup);
  });
}

type Coin = ReturnType<typeof paymentCoin>;

/** A taproot coin of nobody here, whose spend in the request is as large as a leaf can be. */
function coinWithLargeSpend(value: number): Coin {
  const { address, script } = btc.p2tr(btc.TAPROOT_UNSPENDABLE_KEY);
  if (!address) throw new Error('A taproot output has an address');
  const output = { scriptpubkey: bytesToHex(script), scriptpubkey_address: address, value };
  return { ...paymentCoin('c3', value), address, txid: sentTransaction('c3'.repeat(32), [output]) };
}
interface OpenRequest {
  name: string;
  sentence: RegExp;
  coins: Coin[];
  paid: bigint[];
  sighashType: btc.SigHash;
  /** The coins the wallet is asked to sign. */
  signAtIndex: number[];
  finalScriptWitness?: Uint8Array[];
}
const openRequests: OpenRequest[] = [
  {
    name: 'size-not-checked',
    sentence:
      /^The fee may be very high: .+\. The size of this transaction could not be checked\.$/u,
    coins: [paymentCoin('a1', 5_000), coinWithLargeSpend(75_000)],
    paid: [20_000n],
    sighashType: btc.SigHash.ALL,
    signAtIndex: [0],
    finalScriptWitness: [new Uint8Array(100_000)],
  },
  {
    name: 'outputs-open',
    sentence:
      /^Up to .+ of your coins could go to the fee: this signature does not fix all outputs\.$/u,
    coins: [paymentCoin('a1', 70_000)],
    paid: [5_000n, 64_000n],
    sighashType: btc.SigHash.SINGLE,
    signAtIndex: [0],
  },
  {
    name: 'highest-amount',
    sentence: /^The fee may be very high: up to [^,]+\.$/u,
    coins: [paymentCoin('a1', 40_000), paymentCoin('a2', 3_000)],
    paid: [5_000n, 5_000n],
    sighashType: btc.SigHash.ALL_ANYONECANPAY,
    signAtIndex: [0, 1],
  },
];

for (const {
  name,
  sentence,
  coins,
  paid,
  sighashType,
  signAtIndex,
  finalScriptWitness,
} of openRequests) {
  test(`a signPsbt request says how high its fee can be: ${name}`, async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.slow();
    await mockPlainSendAccount(context, coins);
    // Without any rate the limit is a fixed one.
    await context.route('**/v1/fees/precise', route => route.fulfill({ status: 503, body: '' }));
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await connectSite(context);
    await waitForOpenRequests(page, []);
    await page.goto('localhost:3000', { waitUntil: 'networkidle' });

    const tx = new btc.Transaction();
    // A transaction with a signed input takes no other output.
    for (const amount of paid) tx.addOutputAddress(RECIPIENT, amount);
    for (const [at, { address, txid, value, vout }] of coins.entries()) {
      const isSigned = signAtIndex.includes(at);
      tx.addInput({
        txid: hexToBytes(txid),
        index: vout,
        witnessUtxo: {
          script: btc.OutScript.encode(btc.Address().decode(address)),
          amount: BigInt(value),
        },
        ...(isSigned ? { sighashType } : { finalScriptWitness }),
      });
    }
    const request = JSON.stringify({
      hex: bytesToHex(tx.toPSBT()),
      network: 'mainnet',
      signAtIndex,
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
    await popup.setViewportSize({ width: 390, height: 760 });
    const warning = popup.getByTestId(SendCryptoAssetSelectors.PsbtHighFee);
    await expect(warning).toHaveText(sentence, requestReady);
    const box = popup.getByRole('checkbox', { name: 'I want to pay this fee.' });
    await expect(box).not.toBeChecked();
    await expect(popup.getByTestId('sign-psbt-confirm-button')).toBeDisabled();
    await box.scrollIntoViewIfNeeded();
    await expect(warning).toBeInViewport({ ratio: 1 });
    await capture(popup, `sign-fee-very-high-${name}`);
    await popup.getByRole('button', { name: 'Cancel' }).click();
    expect(await answer).toMatchObject({ error: { code: 4001 } });
    await closeOnceAnswered(popup);
  });
}
