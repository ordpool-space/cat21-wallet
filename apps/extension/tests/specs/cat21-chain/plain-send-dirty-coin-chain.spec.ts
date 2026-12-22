import { type BrowserContext, type Locator, type Page, expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { seedDirtyCoin } from 'ordpool-sdk/e2e';

import { BtcFeeType } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';
import type { SendPage } from '../../page-object-models/send.page';
import {
  type BroadcastCapture,
  fundCleanCoin,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitOutpointClassifiedDirty,
  waitOutputIndexed,
} from './regtest-harness';

/**
 * A PLAIN BTC send through the wallet's own send form on regtest spends no
 * coin that carries an asset and no taproot coin (HARD RULE #2), and names
 * the asset coin it keeps out before the CTA.
 *
 * The coin selection the send form runs (`determineUtxosForSpend`, Leather's)
 * takes the LARGEST coins first. So the coin the guard must keep out is seeded
 * as the largest covering coin: with the guard off, selection takes it; with
 * it on, the smaller clean coin pays. A dirty coin smaller than the clean one
 * would never be selected either way and would prove nothing.
 *
 * A fresh mnemonic per test makes the account's coins exactly the ones seeded
 * here (see cat21-dirty-coin-multiclass-chain.spec.ts for why that matters).
 *
 * MUTATION CHECK (by hand): in `plain-send-coins.model.ts` make
 * `planPlainSendCoins` put every payment coin into `spendable`. The first and
 * second test then go RED (the send spends the inscription coin); make
 * `usePlainSendCoins` read `useCurrentUtxos()` (the joined account set) in
 * place of `useCurrentNativeSegwitUtxos()` and the third goes RED.
 *
 * The review screen shows what the chain then holds: amount, recipient and
 * fee, with and without a change output. Its mutation: in
 * `determineUtxosForSpend` return the fee as size times rate; the case without
 * a change output goes RED.
 *
 * Prereqs: the regtest stack WITH the full ord (:8081), as for the other
 * cat21-chain specs.
 */

const CLEAN_BTC = 0.0005; // 50 000 sats, covers the amount plus fee
const DIRTY_SATS = 200_000; // the largest coin: what largest-first selection takes
const SEND_BTC = '0.0002';

async function openSendForm(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/popup.html#/send/btc`);
  await expect(page.getByTestId(SendCryptoAssetSelectors.SendForm)).toBeVisible();
  // The coins are scanned before the form lets the send go on.
  await expect(page.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn)).toHaveText('Continue');
}

async function sendAtLowFee(sendPage: SendPage, capture: BroadcastCapture): Promise<string> {
  await sendPage.previewSendTxButton.click();
  await sendPage.feesListItem.filter({ hasText: BtcFeeType.Low }).click();
  const before = capture.txids.length;
  // The BTC review screen's button ("Confirm and send transaction").
  await sendPage.clickInfoCardButton();
  await expect
    .poll(() => capture.txids.length, { message: 'the send never broadcast' })
    .toBe(before + 1);
  return capture.txids[capture.txids.length - 1];
}

/** Sats as the review screen writes them, for example `0.00049600 BTC`. */
function shownBtc(sats: number) {
  return `${(sats / 1e8).toFixed(8)} BTC`;
}

/** The text of a screen, every kind of space as a plain one. */
async function textOf(locator: Locator) {
  return (await locator.innerText()).replace(/\s/g, ' ');
}

async function onboard(
  context: BrowserContext,
  page: Page,
  extensionId: string,
  onboardingPage: { signInExistingUser(mnemonic: string): Promise<void> }
) {
  const capture = newCapture();
  await installRegtestRoutes(context, capture);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
  await switchToRegtestNetwork(page, extensionId);
  return capture;
}

test.describe('A plain BTC send keeps asset coins out (regtest)', () => {
  test('an inscription coin that largest-first selection would take is not an input, and the form names it', async ({
    context,
    page,
    extensionId,
    onboardingPage,
    sendPage,
  }) => {
    const capture = await onboard(context, page, extensionId, onboardingPage);
    const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');

    const clean = await fundCleanCoin(paymentAddress, CLEAN_BTC);
    const dirty = await seedDirtyCoin({
      asset: 'inscription',
      address: paymentAddress,
      valueSats: DIRTY_SATS,
    });
    mine(3);
    await waitElectrsSynced();
    await waitOutputIndexed(dirty.txid, dirty.vout);
    await waitOutpointClassifiedDirty(dirty.outpoint);

    await openSendForm(page, extensionId);
    // Named before the CTA: the line for THIS inscription (its full id is the
    // line's title). The regtest chain is shared, so other lines may be there.
    const keptOutLine = page.locator(
      `[data-testid="${SendCryptoAssetSelectors.PlainSendKeptOutAsset}"][title="${dirty.assetId}"]`
    );
    await expect(keptOutLine).toHaveCount(1);
    await expect(keptOutLine).toContainText('Inscription');

    await sendPage.amountInput.fill(SEND_BTC);
    await sendPage.recipientInput.fill(newRegtestAddress('bech32'));
    const txid = await sendAtLowFee(sendPage, capture);

    // The inscription coin is the largest covering coin, so with the clean
    // filter gone the selection takes it and this fails.
    const tx = await getEsploraTx(txid);
    const inputs = tx.vin.map(i => `${i.txid}:${i.vout}`);
    expect(inputs).not.toContain(dirty.outpoint);
    expect(inputs).toContain(clean.outpoint);
  });

  test('send max leaves the inscription coin out', async ({
    context,
    page,
    extensionId,
    onboardingPage,
    sendPage,
  }) => {
    const capture = await onboard(context, page, extensionId, onboardingPage);
    const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');

    const clean = await fundCleanCoin(paymentAddress, CLEAN_BTC);
    const dirty = await seedDirtyCoin({
      asset: 'inscription',
      address: paymentAddress,
      valueSats: DIRTY_SATS,
    });
    mine(3);
    await waitElectrsSynced();
    await waitOutputIndexed(dirty.txid, dirty.vout);
    await waitOutpointClassifiedDirty(dirty.outpoint);

    await openSendForm(page, extensionId);
    await sendPage.recipientInput.fill(newRegtestAddress('bech32'));
    await sendPage.sendMaxButton.click();
    const txid = await sendAtLowFee(sendPage, capture);

    // Send max spends every spendable coin: with the clean filter gone, the
    // inscription coin too.
    const tx = await getEsploraTx(txid);
    const inputs = tx.vin.map(i => `${i.txid}:${i.vout}`);
    expect(inputs).not.toContain(dirty.outpoint);
    expect(inputs).toEqual([clean.outpoint]);
  });

  test('a clean coin on the taproot address is never an input', async ({
    context,
    page,
    extensionId,
    onboardingPage,
    sendPage,
  }) => {
    const capture = await onboard(context, page, extensionId, onboardingPage);
    const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
    const taprootAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');

    const clean = await fundCleanCoin(paymentAddress, CLEAN_BTC);
    // The larger coin, clean, on the ordinals address.
    const taproot = await fundCleanCoin(taprootAddress, DIRTY_SATS / 1e8);
    mine(1);
    await waitElectrsSynced();

    await openSendForm(page, extensionId);
    await sendPage.amountInput.fill(SEND_BTC);
    await sendPage.recipientInput.fill(newRegtestAddress('bech32'));
    const txid = await sendAtLowFee(sendPage, capture);

    const tx = await getEsploraTx(txid);
    expect(tx.vin.some(i => i.txid === taproot.txid && i.vout === taproot.vout)).toBe(false);
    expect(tx.vin.some(i => i.txid === clean.txid && i.vout === clean.vout)).toBe(true);
  });

  const cleanSats = Math.round(CLEAN_BTC * 1e8);
  for (const { name, amountSats, changeOutputs } of [
    // 400 sats are left at the low rate: less than the fee plus the dust threshold.
    { name: 'without a change output', amountSats: cleanSats - 400, changeOutputs: 0 },
    { name: 'with a change output', amountSats: 20_000, changeOutputs: 1 },
  ]) {
    test(`the review screen of a send ${name} shows what the chain holds`, async ({
      context,
      page,
      extensionId,
      onboardingPage,
      sendPage,
    }) => {
      const capture = await onboard(context, page, extensionId, onboardingPage);
      const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
      const recipient = newRegtestAddress('bech32');

      const clean = await fundCleanCoin(paymentAddress, CLEAN_BTC);
      const dirty = await seedDirtyCoin({
        asset: 'inscription',
        address: paymentAddress,
        valueSats: DIRTY_SATS,
      });
      mine(3);
      await waitElectrsSynced();
      await waitOutputIndexed(dirty.txid, dirty.vout);
      await waitOutpointClassifiedDirty(dirty.outpoint);

      await openSendForm(page, extensionId);
      await sendPage.amountInput.fill((amountSats / 1e8).toFixed(8));
      await sendPage.recipientInput.fill(recipient);
      await sendPage.previewSendTxButton.click();
      const lowOption = sendPage.feesListItem.filter({ hasText: BtcFeeType.Low });
      const optionText = await textOf(lowOption);
      await lowOption.click();
      await expect(sendPage.confirmationDetails).toBeVisible();
      const recipientText = await textOf(sendPage.confirmationDetailsRecipient);
      const reviewText = await textOf(sendPage.confirmationDetails);
      await sendPage.clickInfoCardButton();
      await expect
        .poll(() => capture.txids.length, { message: 'the send never broadcast' })
        .toBe(1);

      mine(1);
      await waitElectrsSynced();
      const tx = await getEsploraTx(capture.txids[0]);
      expect(tx.status.confirmed).toBe(true);
      expect(tx.vin.map(i => `${i.txid}:${i.vout}`)).toEqual([clean.outpoint]);
      const [sent, ...change] = tx.vout;
      expect(sent).toMatchObject({ scriptpubkey_address: recipient, value: amountSats });
      expect(change).toHaveLength(changeOutputs);
      for (const output of change) {
        expect(output).toMatchObject({
          scriptpubkey_address: paymentAddress,
          value: cleanSats - amountSats - tx.fee,
        });
      }

      expect(recipientText.replaceAll(' ', '')).toContain(recipient);
      expect(reviewText).toContain(`Sending ${shownBtc(amountSats)}`);
      // The total the account spends: the amount and the fee.
      expect(reviewText).toContain(`Total spend ${shownBtc(amountSats + tx.fee)}`);
      expect(reviewText).toContain(`Fee ${shownBtc(tx.fee)} Chosen rate:`);
      expect(optionText).toContain(shownBtc(tx.fee));
    });
  }
});
