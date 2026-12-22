import { type Page, expect } from '@playwright/test';
import { hex } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import * as btc from '@scure/btc-signer';
import { pubECDSA, randomPrivateKeyBytes } from '@scure/btc-signer/utils';
import { decryptMnemonic } from '@stacks/encryption';
import {
  getTestSoftwareAccountDefaultWalletState,
  testAccountSessionKey,
  testFingerprint,
} from '@tests/page-object-models/onboarding.page';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { KnownOrdinalWalletType, Network, executeMint } from 'ordpool-sdk/core';
import { seedDirtyCoin } from 'ordpool-sdk/e2e';

import { BtcFeeType } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';
import {
  approveUntilBroadcast,
  fundCleanCoin,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  postRawTx,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitForCatAtOutput,
  waitOrdStockIndexed,
  waitOutpointClassifiedDirty,
  waitOutputIndexed,
} from './regtest-harness';

/**
 * A coin at another address of the account than the payment address, the case
 * of a seed also used in another wallet, against a real node:
 *
 *   1. NODE TRUTH   - a mint built as the SDK builds it (the payment address's
 *                     script on the input) over such a coin is refused, while
 *                     the same mint over a coin at the payment address is taken.
 *   2. CHAIN TRUTH  - the wallet's own mint leaves such a coin alone, although
 *                     it is the smallest that covers, pays with one at the
 *                     payment address, and confirms.
 *   3. THE ADVICE   - what the dialog tells the person to do works: "Send max"
 *                     to the own address, then the mint pays with that coin and
 *                     the sentence is gone.
 *   4. WHAT COUNTS  - a coin elsewhere that carries an inscription is not in the
 *                     dialog's sum, which the real ords decide.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };
const FEE_RATE = 5;
/** Covers a mint at FEE_RATE (546 sats and the fee), and is smaller than any coin the lane funds. */
const FOREIGN_BTC = 0.0001;
const PAYMENT_BTC = 0.0005;
/** Above the wallet's dust threshold and too little for a mint at FEE_RATE (546 sats and the fee). */
const SMALL_PAYMENT_BTC = 0.00001;
const CHANGE_BTC = 0.0005;

/** A native-segwit key with its regtest address and script. */
function segwitKey(privateKey: Uint8Array) {
  const publicKey = pubECDSA(privateKey);
  const { address, script } = btc.p2wpkh(publicKey, REGTEST);
  if (!address) throw new Error('no address for the key');
  return { privateKey, publicKey, address, script };
}
type SegwitKey = ReturnType<typeof segwitKey>;

/** The test account's key at the receive index; regtest keys sit on mainnet's coin type. */
async function receiveKey(index: number): Promise<SegwitKey> {
  const { encryptedSecretKey } =
    getTestSoftwareAccountDefaultWalletState().softwareKeys.entities[testFingerprint];
  return keyAt(await decryptMnemonic(encryptedSecretKey, testAccountSessionKey), `0/${index}`);
}

/** The key of account 0 at `path` (`<change>/<index>`). */
function keyAt(mnemonic: string, path: string): SegwitKey {
  const { privateKey } = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive(
    `m/84'/0'/0'/${path}`
  );
  if (!privateKey) throw new Error(`the account has no key at ${path}`);
  return segwitKey(privateKey);
}

/** Opens the mint's confirm dialog on a fresh page, which scans every address again. */
async function openMintDialog(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
  await page.reload();
  await page.getByTestId('cat21-mint-form').waitFor({ state: 'visible' });
  await page.locator('input[name="feeRate"]').fill(String(FEE_RATE));
  await page.getByTestId('cat21-mint-form-submit').click();
  await page.getByTestId('cat21-confirmation-approve').waitFor({ state: 'visible' });
}

/** The sentence of the dialog for `sats` (grouped) and the payment address. */
function otherAddressSentence(sats: string, paymentAddress: string) {
  return `Up to ${sats}\u00a0sats sit at other addresses of this account and cannot pay here. To use them, first send everything to your own address ${paymentAddress} with "Send max".`;
}

/** The coin, on both ords: the wallet's scan reads it from each. */
async function fundOnBothOrds(address: string, amountBtc: number) {
  const coin = await fundCleanCoin(address, amountBtc);
  await waitOutputIndexed(coin.txid, coin.vout);
  await waitOrdStockIndexed(coin.txid, coin.vout);
  return { ...coin, value: Math.round(amountBtc * 1e8) };
}

/**
 * A mint the SDK builds for the payment key over `coin`, wherever that coin
 * sits, signed with the payment key; the raw transaction, not sent.
 */
async function sdkMintOver(
  coin: { txid: string; vout: number; value: number },
  payment: SegwitKey,
  recipientAddress: string
): Promise<string> {
  let raw = '';
  await executeMint(
    {
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: Network.Regtest,
      paymentPublicKey: payment.publicKey,
      paymentAddress: payment.address,
      recipientAddress,
      feeRatePerVbyte: FEE_RATE,
      fundingTopology: 'separate-payment-address',
      ownAddresses: [payment.address],
      selectedFundingUtxo: null,
    },
    {
      utxos: { spendableUtxos: () => Promise.resolve([coin]) },
      scan: { classify: () => Promise.resolve('clean') },
      catUtxoContent: {
        inspectCatUtxo: () =>
          Promise.resolve({ indexed: true, assets: [], runeNames: [], runeBalances: {} }),
      },
      sign: {
        sign(psbt) {
          const tx = btc.Transaction.fromPSBT(psbt);
          tx.sign(payment.privateKey);
          tx.finalize();
          return Promise.resolve({ hex: tx.hex, weight: tx.weight });
        },
      },
      broadcast: {
        broadcast(signedTxHex) {
          raw = signedTxHex;
          const { id } = btc.Transaction.fromRaw(hex.decode(signedTxHex));
          return Promise.resolve({ txid: id, channel: 'mempool' });
        },
      },
    },
    { assetSpend: 'refuse' }
  );
  return raw;
}

/** Spends the coin with the key of its own address, so later specs of the lane never meet it. */
async function sweep(coin: { txid: string; vout: number; value: number }, key: SegwitKey) {
  const tx = new btc.Transaction();
  tx.addInput({
    txid: coin.txid,
    index: coin.vout,
    witnessUtxo: { script: key.script, amount: BigInt(coin.value) },
  });
  tx.addOutputAddress(newRegtestAddress('bech32'), BigInt(coin.value - 1_000), REGTEST);
  tx.sign(key.privateKey);
  tx.finalize();
  const answer = await postRawTx(tx.hex);
  expect(answer, 'the coin is spendable with its own key').toEqual({ status: 200, body: tx.id });
  mine(1);
  await waitElectrsSynced();
}

test.describe('a coin at another address of the account (regtest chain truth)', () => {
  test('the node refuses a mint that writes the payment script on it', async () => {
    // Two fresh keys in the roles of the payment address and another address, so
    // the wallet account the other specs share keeps no coin of this test.
    const payment = segwitKey(randomPrivateKeyBytes());
    const other = segwitKey(randomPrivateKeyBytes());
    const foreignCoin = await fundOnBothOrds(other.address, FOREIGN_BTC);
    const paymentCoin = await fundOnBothOrds(payment.address, FOREIGN_BTC);
    const recipient = newRegtestAddress('bech32m');

    const refused = await postRawTx(await sdkMintOver(foreignCoin, payment, recipient));
    // The node's own words: the payment key's hash is not the one in the
    // coin's script. The txids in them change with every run.
    expect(refused.status).toBe(400);
    const lead = 'sendrawtransaction RPC error: ';
    expect(refused.body.slice(0, lead.length)).toBe(lead);
    const rpcError: unknown = JSON.parse(refused.body.slice(lead.length));
    expect(rpcError).toMatchObject({
      code: -26,
      message: expect.stringContaining(
        'mempool-script-verify-flag-failed (Script failed an OP_EQUALVERIFY operation)'
      ),
    });
    expect(rpcError).toMatchObject({
      message: expect.stringContaining(`spending ${foreignCoin.outpoint}`),
    });

    // The same build over a coin at the payment address is taken, so it is the
    // coin's address the node refused, not the build.
    const taken = await postRawTx(await sdkMintOver(paymentCoin, payment, recipient));
    expect(taken.status, taken.body).toBe(200);

    // The refused coin is still there, and its own key spends it.
    await sweep(foreignCoin, other);
  });

  test('a mint pays with the payment address, not with the smaller coin elsewhere', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const capture = newCapture();
    await installRegtestRoutes(context, capture);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);
    const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
    // The key derivation of this spec is the wallet's own.
    expect((await receiveKey(0)).address).toBe(paymentAddress);

    const other = await receiveKey(1);
    const foreignCoin = await fundOnBothOrds(other.address, FOREIGN_BTC);
    await fundOnBothOrds(paymentAddress, PAYMENT_BTC);

    await openMintDialog(page, extensionId);
    // The payment address covers the mint, so the dialog names no coin elsewhere.
    await expect(page.getByTestId('cat21-cost-you-pay')).toBeVisible();
    await expect(page.getByTestId('cat21-other-address-funds')).toHaveCount(0);
    const mintTxid = await approveUntilBroadcast(page, capture);

    const mintTx = await getEsploraTx(mintTxid);
    expect(mintTx.locktime).toBe(21);
    expect(mintTx.vin).toHaveLength(1);
    const [funding] = mintTx.vin;
    expect(`${funding.txid}:${funding.vout}`).not.toBe(foreignCoin.outpoint);
    const fundingTx = await getEsploraTx(funding.txid);
    expect(fundingTx.vout[funding.vout]?.scriptpubkey_address).toBe(paymentAddress);

    mine(1);
    await waitElectrsSynced();
    expect((await getEsploraTx(mintTxid)).status.confirmed).toBe(true);
    expect((await waitForCatAtOutput(mintTxid, 0)).cats.length).toBeGreaterThan(0);

    await sweep(foreignCoin, other);
  });

  test('the dialog counts the clean coin elsewhere, not the one with an inscription', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    await installRegtestRoutes(context, newCapture());
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    const mnemonic = generateMnemonic(wordlist);
    await onboardingPage.signInExistingUser(mnemonic);
    await switchToRegtestNetwork(page, extensionId);
    const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');

    await fundOnBothOrds(paymentAddress, SMALL_PAYMENT_BTC);
    await fundOnBothOrds(keyAt(mnemonic, '1/0').address, CHANGE_BTC);
    const inscribed = await seedDirtyCoin({
      asset: 'inscription',
      address: keyAt(mnemonic, '0/1').address,
      valueSats: 200_000,
    });
    mine(1);
    await waitElectrsSynced();
    await waitOutputIndexed(inscribed.txid, inscribed.vout);
    await waitOutpointClassifiedDirty(inscribed.outpoint);

    await openMintDialog(page, extensionId);
    await expect(page.getByTestId('cat21-other-address-funds')).toHaveText(
      otherAddressSentence('50\u00a0000', paymentAddress)
    );
  });

  test('"Send max" to the own address, as the dialog says, makes the sats pay for a mint', async ({
    context,
    page,
    extensionId,
    onboardingPage,
    sendPage,
  }) => {
    const capture = newCapture();
    await installRegtestRoutes(context, capture);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    // A fresh seed: the account holds the two coins below and nothing else.
    const mnemonic = generateMnemonic(wordlist);
    await onboardingPage.signInExistingUser(mnemonic);
    await switchToRegtestNetwork(page, extensionId);
    const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
    expect(keyAt(mnemonic, '0/0').address).toBe(paymentAddress);

    const paymentCoin = await fundOnBothOrds(paymentAddress, SMALL_PAYMENT_BTC);
    const changeCoin = await fundOnBothOrds(keyAt(mnemonic, '1/0').address, CHANGE_BTC);

    await openMintDialog(page, extensionId);
    await expect(page.getByTestId('cat21-other-address-funds')).toHaveText(
      otherAddressSentence('50\u00a0000', paymentAddress)
    );
    const ownAddress = await page.getByTestId('cat21-other-address').innerText();

    // The advice, word for word, in the send form.
    await page.goto(`chrome-extension://${extensionId}/popup.html#/send/btc`);
    await expect(page.getByTestId(SendCryptoAssetSelectors.SendForm)).toBeVisible();
    await expect(sendPage.previewSendTxButton).toHaveText('Continue');
    await sendPage.recipientInput.fill(ownAddress);
    await expect(sendPage.sendMaxButton).toHaveText('Send max');
    await sendPage.sendMaxButton.click();
    await sendPage.previewSendTxButton.click();
    await sendPage.feesListItem.filter({ hasText: BtcFeeType.Low }).click();
    await sendPage.clickInfoCardButton();
    await expect.poll(() => capture.txids.length, { message: 'the send never broadcast' }).toBe(1);
    const [sendTxid] = capture.txids;
    const sendTx = await getEsploraTx(sendTxid);
    expect(sendTx.vin.map(i => `${i.txid}:${i.vout}`).sort()).toEqual(
      [paymentCoin.outpoint, changeCoin.outpoint].sort()
    );
    expect(sendTx.vout.map(o => o.scriptpubkey_address)).toEqual([paymentAddress]);
    mine(1);
    await waitElectrsSynced();
    await waitOutputIndexed(sendTxid, 0);
    await waitOrdStockIndexed(sendTxid, 0);

    await openMintDialog(page, extensionId);
    // The price is there once the coins are read, so the missing sentence is an answer.
    await expect(page.getByTestId('cat21-cost-you-pay')).toBeVisible();
    await expect(page.getByTestId('cat21-other-address-funds')).toHaveCount(0);
    const mintTxid = await approveUntilBroadcast(page, capture);
    const mintTx = await getEsploraTx(mintTxid);
    expect(mintTx.locktime).toBe(21);
    expect(mintTx.vin.map(i => `${i.txid}:${i.vout}`)).toEqual([`${sendTxid}:0`]);
    mine(1);
    await waitElectrsSynced();
    expect((await waitForCatAtOutput(mintTxid, 0)).cats.length).toBeGreaterThan(0);
  });
});
