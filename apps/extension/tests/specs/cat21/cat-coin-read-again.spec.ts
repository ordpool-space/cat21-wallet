import { type BrowserContext, type Page, expect } from '@playwright/test';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { TEST_ACCOUNT_1_TAPROOT_ADDRESS } from '@tests/mocks/constants';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  catCoin,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { storedWalletId } from '@tests/stored-wallet-id';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

const CAT_NUMBER = 42;
const PRICE_SATS = 50_000;

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

async function capture(page: Page, name: string) {
  fs.mkdirSync(outDir, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(outDir, `${name}.png`), animations: 'disabled' });
}

type Cat = ReturnType<typeof catCoin>;

/** An account with a cat whose coin the ords know only once `isCoinKnown` is set. */
async function mockAccountWithCat(context: BrowserContext) {
  const cat = catCoin('c4', TEST_ACCOUNT_1_TAPROOT_ADDRESS);
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000), cat]);
  const answers = { isCoinKnown: false };
  await context.route(
    url =>
      /^ord\.(cat21|ordpool)\.space$/u.test(url.hostname) &&
      decodeURIComponent(url.pathname) === `/output/${cat.txid}:${cat.vout}`,
    route =>
      answers.isCoinKnown
        ? route.fallback()
        : route.fulfill({ status: 404, body: 'unknown output' })
  );
  await context.route(
    url => url.hostname === 'ord.cat21.space' && /^\/(cat|inscription)\//u.test(url.pathname),
    route =>
      route.fulfill({
        json: {
          id: `${cat.txid}i0`,
          number: CAT_NUMBER,
          satpoint: `${cat.txid}:${cat.vout}:0`,
          address: cat.address,
          content_type: null,
          height: cat.height,
          fee: 1_000,
          weight: 500,
          value: cat.value,
          block_hash: 'ab'.repeat(32),
          timestamp: 1_720_000_000,
        },
      })
  );
  return { cat, answers };
}

async function openTransfer(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-transfer`);
  await page.locator('[name="catNumber"]').fill(String(CAT_NUMBER));
  await page.locator('[name="recipient"]').fill(RECIPIENT);
  await page.locator('[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-transfer-form-submit').click();
}

/** A buyer's bid with the buyer's input final, as the seller's window gets it. */
function bidFor(cat: Cat) {
  function scriptOf(address: string) {
    return btc.OutScript.encode(btc.Address().decode(address));
  }
  const bid = new btc.Transaction({ lockTime: 21 });
  bid.addInput({
    txid: cat.txid,
    index: cat.vout,
    witnessUtxo: { script: scriptOf(cat.address), amount: BigInt(cat.value) },
  });
  bid.addInput({
    txid: 'ab'.repeat(32),
    index: 1,
    witnessUtxo: { script: scriptOf(RECIPIENT), amount: 200_000n },
  });
  bid.addOutputAddress(RECIPIENT, BigInt(cat.value));
  bid.addOutputAddress(PAYMENT_ADDRESS, BigInt(PRICE_SATS + cat.value));
  // Last, because a final input fixes the outputs.
  bid.updateInput(1, {
    finalScriptWitness: [new Uint8Array([0x30, 0x01]), new Uint8Array(33)],
  });
  return hex.encode(bid.toPSBT());
}

async function openAcceptedBid(page: Page, extensionId: string, cat: Cat) {
  const request = {
    walletId: await storedWalletId(page),
    intent: {
      mode: 'manual',
      bidPsbt: bidFor(cat),
      expectedCatId: cat.txid,
      expectedCatIds: [cat.txid],
      expectedInscriptionIds: [],
      expectedPriceSats: PRICE_SATS,
      expectedSellerUtxo: { txid: cat.txid, vout: cat.vout },
    },
    transport: 'popup',
    stashedAt: Date.now(),
  };
  await page.evaluate(
    stashed => chrome.storage.session.set({ 'cat21-request-read-again': stashed }),
    request
  );
  await page.goto(
    `chrome-extension://${extensionId}/index.html#/cat21-accept-bid-confirm?cat21RequestId=read-again`
  );
}

/** The confirm window reads the cat's coin again when the person asks it to. */
for (const { name, open } of [
  { name: 'transfer', open: openTransfer },
  { name: 'accepted-bid', open: openAcceptedBid },
]) {
  test(`"Try again" reads the cat's coin and takes the tick away: ${name}`, async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(120_000);
    const { cat, answers } = await mockAccountWithCat(context);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await open(page, extensionId, cat);

    const approve = page.getByTestId('cat21-confirmation-approve');
    const box = page.getByTestId('cat21-asset-consent-checkbox');
    const tryAgain = page.getByTestId('cat21-cat-unit-try-again');
    await expect(tryAgain).toBeVisible(requestReady);
    // A transfer pays its fee from the wallet's coins. The box comes once they are read, and the
    // read waits for its turn behind the address scan of the sign-in.
    await expect(page.getByTestId('cat21-funding-notice-checking')).toHaveCount(0, requestReady);
    await expect(box).not.toBeChecked();
    await capture(page, `${name}-coin-not-checked`);
    await box.click();
    await expect(approve).toBeEnabled(requestReady);

    await tryAgain.click();
    await expect(box).not.toBeChecked(requestReady);
    await expect(approve).toBeDisabled();

    answers.isCoinKnown = true;
    await tryAgain.click();
    await expect(page.getByTestId('cat21-cat-unit-moves')).toBeVisible(requestReady);
    await expect(box).toHaveCount(0);
    await expect(approve).toBeEnabled(requestReady);
    await capture(page, `${name}-coin-read-again`);
  });
}
