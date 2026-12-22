import { type Page, expect } from '@playwright/test';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { decryptMnemonic } from '@stacks/encryption';
import {
  getTestSoftwareAccountDefaultWalletState,
  testAccountSessionKey,
  testFingerprint,
} from '@tests/page-object-models/onboarding.page';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';

import { test } from '../../fixtures/fixtures';
import {
  fundCleanCoin,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  mintCatViaRawTx,
  newCapture,
  newRegtestAddress,
  postRawTx,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitForCatAtOutput,
  waitOrdStockIndexed,
  waitOutputIndexed,
} from './regtest-harness';

/**
 * A fee bump needs clean inputs, in the real dialog against a real chain:
 *
 *   1. a pending transaction with a cat among its inputs gets no fee field, and
 *      the dialog says why;
 *   2. a pending transaction whose inputs are clean is bumped, and the
 *      replacement confirms.
 *
 * Both are signed here with the account's own key and sent straight to the
 * node, the way a transaction a site built reaches the account's history.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };
const FEE_SATS = 2_000;

interface Coin {
  txid: string;
  vout: number;
  value: number;
}

/** The test account's payment key (0/0); regtest keys sit on mainnet's coin type. */
async function paymentKey(): Promise<Uint8Array> {
  const { encryptedSecretKey } =
    getTestSoftwareAccountDefaultWalletState().softwareKeys.entities[testFingerprint];
  const mnemonic = await decryptMnemonic(encryptedSecretKey, testAccountSessionKey);
  const { privateKey } = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive(
    "m/84'/0'/0'/0/0"
  );
  if (!privateKey) throw new Error('the test account has no payment key');
  return privateKey;
}

/** Signs a transaction over coins of the payment address and leaves it unconfirmed. */
async function sendUnconfirmed(coins: Coin[], outputs: [string, number][]): Promise<string> {
  const key = await paymentKey();
  const { script } = btc.p2wpkh(pubECDSA(key), REGTEST);
  const tx = new btc.Transaction();
  for (const coin of coins) {
    tx.addInput({
      txid: coin.txid,
      index: coin.vout,
      sequence: 0xfffffffd,
      witnessUtxo: { script, amount: BigInt(coin.value) },
    });
  }
  for (const [address, sats] of outputs) tx.addOutputAddress(address, BigInt(sats), REGTEST);
  tx.sign(key);
  tx.finalize();
  const answer = await postRawTx(tx.hex);
  expect(answer).toEqual({ status: 200, body: tx.id });
  return tx.id;
}

/** A clean coin at the address that both ords have indexed. */
async function cleanCoin(address: string, sats: number): Promise<Coin> {
  const { txid, vout } = await fundCleanCoin(address, sats / 1e8);
  await waitOrdStockIndexed(txid, vout);
  return { txid, vout, value: sats };
}

/** Opens the increase-fee dialog of the one pending transaction in the activity list. */
async function openIncreaseFee(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/index.html#/activity`);
  await page.reload();
  // Exact: the activity row is itself a button whose name contains its
  // "Increase fee" button's name.
  const increaseFee = page.getByRole('button', { name: 'Increase fee', exact: true });
  await expect(increaseFee).toHaveCount(1, { timeout: 60_000 });
  await increaseFee.click();
}

test.describe('Increase fee needs clean inputs (regtest chain truth)', () => {
  // No pending transaction of the shared test account carries into a later test.
  test.afterEach(async () => {
    mine(1);
    await waitElectrsSynced();
  });

  test('a cat among the inputs: no fee field, and the reason', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    await installRegtestRoutes(context, newCapture());
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);
    const address = await readReceiveAddress(page, extensionId, 'btc');

    const clean = await cleanCoin(address, 50_000);
    const catTxid = mintCatViaRawTx(address, 0.0001);
    await waitElectrsSynced();
    await waitOutputIndexed(catTxid, 0);
    await waitOrdStockIndexed(catTxid, 0);
    expect((await waitForCatAtOutput(catTxid, 0)).cats.length).toBeGreaterThan(0);
    const cat = { txid: catTxid, vout: 0, value: 10_000 };

    await sendUnconfirmed(
      [clean, cat],
      [
        [newRegtestAddress('bech32m'), 20_000],
        [address, clean.value + cat.value - 20_000 - FEE_SATS],
      ]
    );

    await openIncreaseFee(page, extensionId);
    const blocked = page.getByTestId('increase-fee-inputs-blocked');
    // The content scan refuses, not the shape of the transaction.
    await expect(blocked).toHaveAttribute('data-reason', 'input-carries-assets', {
      timeout: 60_000,
    });
    await expect(blocked).toHaveText(
      'The fee of this transaction cannot be raised, because it could move or lose a cat, an inscription, a rune or a rare sat.'
    );
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toHaveCount(0);
    await expect(page.getByTestId(ActivitySelectors.TransactionSubmitAction)).toBeDisabled();
  });

  test('clean inputs: the fee is raised, and the replacement confirms', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);
    const address = await readReceiveAddress(page, extensionId, 'btc');

    const clean = await cleanCoin(address, 60_000);
    const recipient = newRegtestAddress('bech32');
    const originalTxid = await sendUnconfirmed(
      [clean],
      [
        [recipient, 20_000],
        [address, clean.value - 20_000 - FEE_SATS],
      ]
    );

    await openIncreaseFee(page, extensionId);
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeVisible();
    await page.getByTestId(ActivitySelectors.TransactionSubmitAction).click();
    await expect.poll(() => broadcasts.txids.length, { timeout: 60_000 }).toBe(1);
    const [replacementTxid] = broadcasts.txids;
    expect(replacementTxid).not.toBe(originalTxid);

    mine(1);
    await waitElectrsSynced();
    const replacement = await getEsploraTx(replacementTxid);
    expect(replacement.status.confirmed).toBe(true);
    expect(replacement.fee).toBeGreaterThan(FEE_SATS);
    expect(replacement.vout[0]).toMatchObject({ scriptpubkey_address: recipient, value: 20_000 });
  });
});
