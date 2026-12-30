import { bytesToHex } from '@noble/hashes/utils';
import type { Page } from '@playwright/test';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { pubECDSA, pubSchnorr } from '@scure/btc-signer/utils';
import { decryptMnemonic } from '@stacks/encryption';

import type { BitcoinTx } from '@leather.io/models';

import { SENT_TRANSACTIONS_KEY } from '@shared/storage/sent-transactions-key';

import {
  getTestSoftwareAccountDefaultWalletState,
  testAccountSessionKey,
  testFingerprint,
} from '../page-object-models/onboarding.page';
import { storedWalletId } from '../stored-wallet-id';
import { esploraNotFound, esploraTransaction, sentTransaction } from '../unit/esplora-tx-fetch';

/** A key of the test account; regtest keys sit on mainnet's coin type. */
export async function testAccountKey(path: string): Promise<Uint8Array> {
  const { encryptedSecretKey } =
    getTestSoftwareAccountDefaultWalletState().softwareKeys.entities[testFingerprint];
  const mnemonic = await decryptMnemonic(encryptedSecretKey, testAccountSessionKey);
  const { privateKey } = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive(path);
  if (!privateKey) throw new Error(`the test account has no key at ${path}`);
  return privateKey;
}

interface SignedBtcTx {
  /** As the history of an address lists it. */
  tx: BitcoinTx;
  /** Its bytes. */
  hex: string;
}

/**
 * The transaction `listed` describes, signed by the test account: it spends coins of the
 * described addresses and amounts from transactions that exist, and carries the txid, the
 * witnesses and the size it really has.
 */
export async function signedBtcTx(listed: BitcoinTx): Promise<SignedBtcTx> {
  const paymentKey = await testAccountKey("m/84'/0'/0'/0/0");
  const taprootKey = await testAccountKey("m/86'/0'/0'/0/0");
  const payment = btc.p2wpkh(pubECDSA(paymentKey));
  const taproot = btc.p2tr(pubSchnorr(taprootKey));
  const signed = new btc.Transaction({ lockTime: listed.locktime });
  const coins = listed.vin.map(({ prevout, txid }) => {
    const { scriptpubkey_address: address, value } = prevout;
    const isTaproot = address === taproot.address;
    if (!isTaproot && address !== payment.address) {
      throw new Error(`the test account does not hold ${address}`);
    }
    const output = {
      scriptpubkey: bytesToHex(isTaproot ? taproot.script : payment.script),
      scriptpubkey_address: address,
      value,
    };
    return { isTaproot, output, txid: sentTransaction(txid, [output]) };
  });
  coins.forEach(({ isTaproot, output, txid }, position) =>
    signed.addInput({
      txid,
      index: 0,
      sequence: listed.vin[position].sequence,
      witnessUtxo: {
        script: isTaproot ? taproot.script : payment.script,
        amount: BigInt(output.value),
      },
      ...(isTaproot ? { tapInternalKey: taproot.tapInternalKey } : {}),
    })
  );
  listed.vout.forEach(({ scriptpubkey_address: address, value }) =>
    signed.addOutputAddress(address, BigInt(value))
  );
  coins.forEach(({ isTaproot }, position) =>
    signed.signIdx(isTaproot ? taprootKey : paymentKey, position)
  );
  signed.finalize();
  const { hex, id, vsize, weight } = signed;
  return {
    hex,
    tx: {
      ...listed,
      txid: id,
      vin: listed.vin.map((input, position) => ({
        ...input,
        txid: coins[position].txid,
        vout: 0,
        witness: (signed.getInput(position).finalScriptWitness ?? []).map(bytesToHex),
      })),
      size: vsize,
      weight,
    },
  };
}

/** The bitcoin API's answers for the bytes of `signed` and for the transactions it spends from. */
export async function mockTransactionReads(page: Page, signed: SignedBtcTx[]) {
  await page.route('**/api/tx/*/hex', route => {
    const txid = new URL(route.request().url()).pathname.split('/').at(-2);
    const found = signed.find(({ tx }) => tx.txid === txid);
    return found
      ? route.fulfill({ contentType: 'text/plain', body: found.hex })
      : route.fulfill(esploraNotFound);
  });
  await page.route('**/api/tx/*', route => {
    const txid = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
    const input = signed.flatMap(({ tx }) => tx.vin).find(spent => spent.txid === txid);
    return input
      ? route.fulfill({ json: esploraTransaction(txid, [input.prevout]) })
      : route.fulfill(esploraNotFound);
  });
}

/** Leaves the wallet its own copy of a transaction, as if it had sent it in this session. */
export async function keepCopyOf(page: Page, { hex, tx }: SignedBtcTx) {
  const kept = {
    network: 'mainnet',
    txid: tx.txid,
    rawTx: hex,
  };
  // They count for the stored wallet alone, so they carry its name.
  await page.evaluate(([key, records]) => chrome.storage.session.set({ [key]: records }), [
    SENT_TRANSACTIONS_KEY,
    { walletId: await storedWalletId(page), sent: [kept] },
  ] as const);
}

/** Takes the wallet's own copies away, as the end of a browser session does. */
export async function dropCopies(page: Page) {
  await page.evaluate(key => chrome.storage.session.remove(key), SENT_TRANSACTIONS_KEY);
}
