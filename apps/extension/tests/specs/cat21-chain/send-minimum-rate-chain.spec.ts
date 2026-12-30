import { expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import * as btc from '@scure/btc-signer';
import { pubSchnorr, randomPrivateKeyBytes } from '@scure/btc-signer/utils';
import { readReview, shownSats } from '@tests/fixtures/shown-send';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';

import { test } from '../../fixtures/fixtures';
import {
  askMempool,
  fundAddressUnconfirmed,
  fundCleanCoin,
  getAddressUtxos,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  nodeRelayMinimumSatPerKvb,
  postRawTx,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitEsploraSynced,
} from './regtest-harness';

/**
 * The fee at the lowest rate a node relays: whole vbytes times the rate,
 * rounded up. The first test asks the node about that rule, with the fee taken
 * from the signed transaction; that the coin selection asks for the same fee is
 * in `fee-of-signed-send.spec.ts` (@leather.io/bitcoin). In the second the
 * wallet itself sends at this rate.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

const MINIMUM_RATE = 0.1;
const NETWORK = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };

function feeAtMinimumRate(weight: number): number {
  return Math.ceil(Math.ceil(weight / 4) / 10);
}

test.beforeEach(() => {
  test.setTimeout(180_000);
  expect(nodeRelayMinimumSatPerKvb()).toBe(MINIMUM_RATE * 1000);
});

test('the fee of twelve coins at the minimum rate is the smallest the node takes', async () => {
  const COINS = 12;
  const COIN_SATS = 20_000;
  const key = randomPrivateKeyBytes();
  const payment = btc.p2tr(pubSchnorr(key), undefined, NETWORK);
  const { address } = payment;
  if (!address) throw new Error('no taproot address');
  for (let coin = 0; coin < COINS; coin++) fundAddressUnconfirmed(address, COIN_SATS / 1e8);
  mine(1);
  await waitEsploraSynced();
  // rbitcoin indexes the history of an address after the block itself.
  await expect
    .poll(async () => (await getAddressUtxos(address)).length, { timeout: 60_000 })
    .toBe(COINS);
  const coins = await getAddressUtxos(address);
  const recipient = newRegtestAddress('bech32');
  const change = newRegtestAddress('bech32');

  /** All coins to a recipient and a change output, which gets what the fee leaves over. */
  function signedAt(feeSats: number) {
    const tx = new btc.Transaction();
    for (const { txid, vout, value } of coins) {
      tx.addInput({
        txid,
        index: vout,
        witnessUtxo: { script: payment.script, amount: BigInt(value) },
        tapInternalKey: payment.tapInternalKey,
      });
    }
    tx.addOutputAddress(recipient, 200_000n, NETWORK);
    tx.addOutputAddress(change, BigInt(COINS * COIN_SATS - 200_000 - feeSats), NETWORK);
    tx.sign(key);
    tx.finalize();
    return tx;
  }

  // A Schnorr signature has one fixed length, so the size is the same at every fee.
  const fee = feeAtMinimumRate(signedAt(0).weight);
  expect(askMempool(signedAt(fee).hex)).toMatchObject({ allowed: true });
  expect(askMempool(signedAt(fee - 1).hex)).toMatchObject({
    allowed: false,
    'reject-reason': expect.stringContaining('min relay fee not met'),
  });

  const sent = await postRawTx(signedAt(fee).hex);
  expect(sent.status, sent.body).toBe(200);
});

test('the wallet sends two coins at the minimum rate, and the send confirms', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  sendPage,
}) => {
  const capture = newCapture();
  await installRegtestRoutes(context, capture);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
  await switchToRegtestNetwork(page, extensionId);
  const address = await readReceiveAddress(page, extensionId, 'btc');
  const coins = [await fundCleanCoin(address, 0.0003), await fundCleanCoin(address, 0.0003)];
  const recipient = newRegtestAddress('bech32');

  await page.goto(`chrome-extension://${extensionId}/popup.html#/send/btc`);
  await expect(page.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn)).toHaveText('Continue');
  await sendPage.amountInput.fill('0.00045');
  await sendPage.recipientInput.fill(recipient);
  await sendPage.previewSendTxButton.click();
  await page.getByTestId('tab-custom').click();
  await page.getByTestId(ActivitySelectors.TransactionActionFeeInput).fill(`${MINIMUM_RATE}`);
  await sendPage.previewSendTxButton.click();
  await expect(sendPage.confirmationDetails).toBeVisible();
  const review = await readReview(page);
  await sendPage.clickInfoCardButton();
  await expect.poll(() => capture.txids.length, { message: 'the send never broadcast' }).toBe(1);

  mine(1);
  await waitEsploraSynced();
  const tx = await getEsploraTx(capture.txids[0]);
  expect(tx.status.confirmed).toBe(true);
  expect(tx.vin.map(input => `${input.txid}:${input.vout}`).sort()).toEqual(
    coins.map(({ outpoint }) => outpoint).sort()
  );
  // The size counts each signature at its longest, 209 vbytes here; a shorter
  // one makes it 208, and the fee is 21 sats for both.
  expect(tx.fee).toBe(feeAtMinimumRate(tx.weight));
  expect(tx.vout.map(({ value }) => value)).toEqual([45_000, 60_000 - 45_000 - tx.fee]);
  expect(review).toMatchObject({
    fee: shownSats(tx.fee),
    totalSpend: shownSats(45_000 + tx.fee),
    chosenRate: 'Chosen rate: 0.1 sat/vB',
  });
});
