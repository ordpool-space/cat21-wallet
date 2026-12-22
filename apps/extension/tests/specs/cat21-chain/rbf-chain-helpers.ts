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

import { fundCleanCoin, postRawTx, waitOrdStockIndexed } from './regtest-harness';

/**
 * Pending transactions of the test account that its own key signs here and that
 * go straight to the node, the way a transaction a site built reaches the
 * account's history, and the increase-fee dialog on them.
 */

const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };
export const FEE_SATS = 2_000;

interface Coin {
  txid: string;
  vout: number;
  value: number;
}

/** The test account's payment key (0/0); regtest keys sit on mainnet's coin type. */
export async function paymentKey(): Promise<Uint8Array> {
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
export async function sendUnconfirmed(coins: Coin[], outputs: [string, number][]): Promise<string> {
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
export async function cleanCoin(address: string, sats: number): Promise<Coin> {
  const { txid, vout } = await fundCleanCoin(address, sats / 1e8);
  await waitOrdStockIndexed(txid, vout);
  return { txid, vout, value: sats };
}

/**
 * Opens the increase-fee dialog of a pending transaction in the activity list:
 * of `txid`, or of the only one that offers it.
 */
export async function openIncreaseFee(page: Page, extensionId: string, txid?: string) {
  await page.goto(`chrome-extension://${extensionId}/index.html#/activity`);
  await page.reload();
  // The row names its transaction by the first and last four characters.
  const rows = txid
    ? page
        .getByRole('button')
        .filter({ hasText: new RegExp(`${txid.slice(0, 4)}\\W+${txid.slice(-4)}`, 'u') })
    : page;
  // Exact: the activity row is itself a button whose name contains its
  // "Increase fee" button's name.
  const increaseFee = rows.getByRole('button', { name: 'Increase fee', exact: true });
  await expect(increaseFee).toHaveCount(1, { timeout: 60_000 });
  await increaseFee.click();
}
