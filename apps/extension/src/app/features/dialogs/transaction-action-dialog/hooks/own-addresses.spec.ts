import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { Network, createInscribeTransactions } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { checkBump } from './cat21-bump-guard';
import { readOriginal } from './original-transaction';
import { signedTransaction } from './original-transaction.fixtures';
import { deriveOwnAddresses } from './own-addresses';

/** The mnemonic of the test vectors in BIP84 and BIP86. */
const root = HDKey.fromMasterSeed(
  mnemonicToSeedSync(
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
  )
);
function xpub(path: string) {
  return root.derive(path).publicExtendedKey;
}
const payment = `wpkh(${xpub("m/84'/0'/0'")})`;
const taproot = `tr(${xpub("m/86'/0'/0'")})`;
const secondPayment = `wpkh(${xpub("m/84'/0'/1'")})`;
const thirdPayment = `wpkh(${xpub("m/84'/0'/2'")})`;

/** The address of `path`, derived here without the wallet's helpers. */
function paymentAddressAt(path: string) {
  const { publicKey } = root.derive(path);
  if (!publicKey) throw new Error('no public key');
  return btc.p2wpkh(publicKey).address ?? '';
}
function derive(descriptors: string[], used = { receive: -1, change: -1 }) {
  return deriveOwnAddresses({ descriptors, network: 'mainnet', highestUsedIndices: () => used });
}

const taprootReceive0 = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';

describe('deriveOwnAddresses', () => {
  it('holds the BIP84 and BIP86 vectors, receive and change', async () => {
    const own = await derive([payment, taproot]);
    expect([
      own.has('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'),
      own.has('bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g'),
      own.has('bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el'),
      own.has(taprootReceive0),
      own.has('bc1p3qkhfews2uk44qtvauqyr2ttdsw7svhkl9nkm9s9c3x4ax5h60wqwruhk7'),
    ]).toEqual([true, true, true, true, true]);
    expect(own.size).toBe(80);
  });

  it('goes 20 past the highest used index of each chain, and stays complete after it', async () => {
    // An account of its own: derived addresses are kept for the session.
    const own = await derive([thirdPayment], { receive: 25, change: -1 });
    expect(own.has(paymentAddressAt("m/84'/0'/2'/0/45"))).toBe(true);
    expect(own.has(paymentAddressAt("m/84'/0'/2'/0/46"))).toBe(false);
    expect(own.has(paymentAddressAt("m/84'/0'/2'/1/19"))).toBe(true);
    expect(own.has(paymentAddressAt("m/84'/0'/2'/1/20"))).toBe(false);
    // A smaller answer later does not take back what is derived.
    expect((await derive([thirdPayment])).has(paymentAddressAt("m/84'/0'/2'/0/45"))).toBe(true);
  });

  it('holds the addresses of every account it is given', async () => {
    const address = paymentAddressAt("m/84'/0'/1'/0/0");
    expect((await derive([payment])).has(address)).toBe(false);
    expect((await derive([payment, secondPayment])).has(address)).toBe(true);
  });

  it("does not hold the commit address of an inscription to the wallet's own account", async () => {
    const { publicKey } = root.derive("m/84'/0'/0'/0/0");
    if (!publicKey) throw new Error('no public key');
    const paymentAddress = paymentAddressAt("m/84'/0'/0'/0/0");
    const { commitAddress } = createInscribeTransactions({
      paymentOutput: { txid: 'a'.repeat(64), vout: 0, value: 60_000, status: { confirmed: true } },
      paymentPublicKey: publicKey,
      paymentAddress,
      recipientAddress: taprootReceive0,
      body: new TextEncoder().encode('later'),
      contentType: 'text/plain',
      feeRatePerVbyte: 5,
      network: Network.Mainnet,
    });
    const own = await derive([payment, taproot]);
    expect(commitAddress).toMatch(/^bc1p/);
    expect(own.has(commitAddress)).toBe(false);

    const { rawTx } = signedTransaction({
      inputs: [{ txid: 'a1'.repeat(32), vout: 0, value: 3_000 }],
      outputs: [
        { address: commitAddress, value: 1_000 },
        { address: paymentAddress, value: 1_000 },
      ],
    });
    await expect(
      checkBump({
        read: { status: 'read', original: readOriginal(rawTx, btc.NETWORK), source: 'kept' },
        paymentAddress,
        readOwnAddresses: () => Promise.resolve(own),
        network: btc.NETWORK,
        readDescendants: () => Promise.resolve({ status: 'known', descendants: [], feeSats: 0 }),
        readCoins: () => Promise.resolve([]),
        readParents: () => Promise.reject(new Error('not reached')),
        payerOf() {
          throw new Error('not reached');
        },
        classify: () => Promise.reject(new Error('not reached')),
        isConfirmed: () => Promise.resolve(true),
      })
    ).resolves.toMatchObject({ status: 'refused', reason: 'foreign-script-output' });
  });
});
