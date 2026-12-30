import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { closeOnceAnswered, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { confirmWithoutCheckedFee, readToEnd } from '@tests/fixtures/confirm-signature';
import { requestReady } from '@tests/fixtures/request-ready';
import { openTestSite } from '@tests/fixtures/test-site';
import { TEST_ACCOUNT_1_TAPROOT_ADDRESS } from '@tests/mocks/constants';
import { RECIPIENT, mockPlainSendAccount } from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { esploraTransaction, sentTransaction } from '@tests/unit/esplora-tx-fetch';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/**
 * A signPsbt request whose fee could not be checked, because the network does
 * not know a coin of it or gave no answer: the window has a box for it, unless
 * the signature fixes the fee the request names, and shows the fee before a
 * signature once it is known.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

// Signing in and the coin scan each take a while on a busy machine.
test.setTimeout(120_000);

function outputAt(address: string, value: number) {
  const script = btc.OutScript.encode(btc.Address().decode(address));
  return { scriptpubkey: bytesToHex(script), scriptpubkey_address: address, value };
}
const ours = outputAt(TEST_ACCOUNT_1_TAPROOT_ADDRESS, 50_000);
const theirs = outputAt(RECIPIENT, 40_000);
const ownTxid = sentTransaction('b1'.repeat(32), [ours]);
const otherTxid = sentTransaction('b2'.repeat(32), [theirs]);

interface Setup {
  inscribed: boolean;
  sighashType: number;
}
/** Opens a request that spends a coin of the wallet and one the network answers with `other`. */
async function openRequest(
  context: BrowserContext,
  site: Page,
  { inscribed, sighashType }: Setup
): Promise<{ popup: Page; answer: Promise<unknown> }> {
  const tx = new btc.Transaction();
  for (const [txid, { scriptpubkey, value }] of [
    [ownTxid, ours],
    [otherTxid, theirs],
  ] as const) {
    tx.addInput({
      txid: hexToBytes(txid),
      index: 0,
      witnessUtxo: { script: hexToBytes(scriptpubkey), amount: BigInt(value) },
    });
  }
  tx.updateInput(0, { sighashType }, true);
  tx.addOutputAddress(TEST_ACCOUNT_1_TAPROOT_ADDRESS, 49_000n);
  tx.addOutputAddress(RECIPIENT, 39_766n);
  const request = JSON.stringify({
    hex: bytesToHex(tx.toPSBT()),
    network: 'mainnet',
    signAtIndex: 0,
    allowedSighash: [sighashType],
  });
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.LeatherProvider.request('signPsbt', ${request}).catch(error => error)`
  );
  const popup = await popupOpens;
  await popup.evaluate(() => {
    window.close = () => undefined;
  });
  await popup.setViewportSize({ width: 390, height: 760 });
  await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown)).toBeVisible(
    requestReady
  );
  await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtSignedInputAsset)).toHaveCount(
    inscribed ? 1 : 0
  );
  return { popup, answer };
}

async function capture(popup: Page, name: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // The end of the window's entrance animations.
  await popup.addStyleTag({ content: '* { opacity: 1 !important }' });
  await popup.screenshot({ path: path.join(OUT_DIR, `${name}.png`), animations: 'disabled' });
}
async function scrollToEnd(popup: Page) {
  await popup
    .getByRole('region', { name: 'Transaction' })
    .evaluate(region => region.scrollTo({ top: region.scrollHeight }));
}

function atOnce() {
  return Promise.resolve();
}

test.describe('a signPsbt request whose fee could not be checked', () => {
  let isOtherKnown = false;
  let whenUnknown = 404;
  let beforeAnswer = atOnce;

  async function signIn(
    { context, page }: { context: BrowserContext; page: Page },
    extensionId: string,
    signInWithTestAccount: (id: string) => Promise<void>,
    inscribed: boolean
  ) {
    isOtherKnown = false;
    beforeAnswer = atOnce;
    const { value } = ours;
    const address = TEST_ACCOUNT_1_TAPROOT_ADDRESS;
    const coin = { txid: ownTxid, vout: 0, value, height: 850_000, address, inscribed };
    await mockPlainSendAccount(context, [coin]);
    await context.route(`**/api/tx/${otherTxid}`, async route => {
      await beforeAnswer();
      return isOtherKnown
        ? route.fulfill({ json: esploraTransaction(otherTxid, [theirs]) })
        : route.fulfill({ status: whenUnknown, body: '' });
    });
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await signInWithTestAccount(extensionId);
    await connectSite(context);
    await waitForOpenRequests(page, []);
    await openTestSite(page);
  }

  test('is confirmed with its box, and once more when the fee is known by then', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    whenUnknown = 404;
    await signIn(
      { context, page },
      extensionId,
      id => onboardingPage.signInWithTestAccount(id),
      false
    );
    const { popup, answer } = await openRequest(context, page, {
      inscribed: false,
      sighashType: btc.SigHash.SINGLE,
    });
    const box = popup.getByRole('checkbox');
    const confirm = popup.getByTestId('sign-psbt-confirm-button');
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtFeeNamed)).toHaveCount(0);
    await scrollToEnd(popup);
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtToRead)).toHaveText(
      'Tick the box above before you confirm.'
    );
    await expect(box).toHaveCount(1);
    await expect(box).not.toBeChecked();
    await expect(confirm).toBeDisabled();
    await expect(popup.getByTestId('sign-psbt-deny-button')).toBeEnabled();
    await capture(popup, 'sign-fee-not-known');
    await box.check();
    await expect(confirm).toBeEnabled();
    await capture(popup, 'sign-fee-not-known-ticked');

    isOtherKnown = true;
    await confirm.click();
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtFeeKnownNow)).toHaveText(
      'The fee is known now. Check it and approve again.'
    );
    await expect(box).toHaveCount(0);
    await readToEnd(popup);
    await capture(popup, 'sign-fee-known-now');
    await confirm.click();
    expect(await answer).toHaveProperty('result.hex');
    await closeOnceAnswered(popup);
  });

  test('can be cancelled while it is read again, and ends when the fee is known at the last read', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    whenUnknown = 404;
    await signIn(
      { context, page },
      extensionId,
      id => onboardingPage.signInWithTestAccount(id),
      false
    );
    const { popup, answer } = await openRequest(context, page, {
      inscribed: false,
      sighashType: btc.SigHash.SINGLE,
    });
    const box = popup.getByRole('checkbox');
    await scrollToEnd(popup);
    await box.check();
    const held = Promise.withResolvers<void>();
    let reads = 0;
    beforeAnswer = async () => {
      reads += 1;
      await held.promise;
      // The window reads the coin first, and the signer after it.
      isOtherKnown = reads === 2;
    };
    await popup.getByTestId('sign-psbt-confirm-button').click();
    await expect.poll(() => reads).toBe(1);
    await expect(box).toBeChecked();
    await expect(box).toBeDisabled();
    await expect(popup.getByTestId('sign-psbt-deny-button')).toBeEnabled();
    await capture(popup, 'sign-fee-read-again');
    held.resolve();
    await expect(
      popup.getByText(
        'The fee of this request is known now, and you have not seen it yet, so nothing was signed. Start the request again from the site.'
      )
    ).toBeVisible();
    await expect(popup.getByText('Close window')).toBeVisible();
    await expect(popup.getByText('Please report issue to requesting app')).toHaveCount(0);
    await capture(popup, 'sign-fee-known-at-the-last-read');
    expect(reads).toBe(2);
    expect(await answer).toHaveProperty('error');
    await closeOnceAnswered(popup);
  });

  test('needs no box when the signature fixes the fee the request names', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    whenUnknown = 404;
    await signIn(
      { context, page },
      extensionId,
      id => onboardingPage.signInWithTestAccount(id),
      false
    );
    const { popup, answer } = await openRequest(context, page, {
      inscribed: false,
      sighashType: btc.SigHash.ALL,
    });
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtFeeNamed)).toContainText(
      'Fee according to the request:'
    );
    await readToEnd(popup);
    await expect(popup.getByRole('checkbox')).toHaveCount(0);
    await capture(popup, 'sign-fee-not-known-no-box');
    await popup.getByTestId('sign-psbt-confirm-button').click();
    expect(await answer).toHaveProperty('result.hex');
    await closeOnceAnswered(popup);
  });

  test('has a box of its own beside the one for what a coin carries', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    whenUnknown = 503;
    await signIn(
      { context, page },
      extensionId,
      id => onboardingPage.signInWithTestAccount(id),
      true
    );
    const { popup, answer } = await openRequest(context, page, {
      inscribed: true,
      sighashType: btc.SigHash.SINGLE,
    });
    const boxes = popup.getByRole('checkbox');
    await expect(boxes).toHaveCount(2);
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtFeeNamed)).toHaveCount(0);
    await capture(popup, 'sign-fee-not-checked-two-boxes-top');
    await boxes.first().check();
    await scrollToEnd(popup);
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtToRead)).toHaveText(
      'Tick every box above before you confirm.'
    );
    await expect(boxes.last()).not.toBeChecked();
    await capture(popup, 'sign-fee-not-checked-two-boxes-end');
    await confirmWithoutCheckedFee(popup);
    expect(await answer).toHaveProperty('result.hex');
    await closeOnceAnswered(popup);
  });
});
