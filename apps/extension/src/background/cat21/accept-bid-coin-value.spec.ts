import ecc from '@bitcoinerlab/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import {
  BIP84_FIRST_ADDRESS,
  BIP84_SECOND_ADDRESS,
  BIP86_FIRST_ADDRESS,
  FINGERPRINT,
  areas,
  storedRoot,
} from '@tests/unit/key-access-fixtures';
import { script as bitcoinScript } from 'bitcoinjs-lib';
import { describe, expect, it } from 'vitest';

import { getAssumedZeroIndexSigningConfig } from '@shared/crypto/bitcoin/signer-config';

import { validateAcceptBid } from './builders/accept-bid-validator';
import { validateBidPsbtWithSdk } from './builders/validate-bid-psbt';
import { type AccountSigning, KeyAccessError, withAccountKeys } from './key-access';

/**
 * The price of a bid counts from the value the bid gives for the cat's coin.
 * These specs pin what makes that value safe to count from, with the real SDK
 * validator and the account's real keys: the coin stands at input 0, a segwit
 * signature commits to its value, and a coin whose signature would not is
 * refused.
 */

const PRICE_SATS = 100_000;
const COIN_SATS = 10_000;
const OTHER_SATS = 9_000;
const CAT_COIN = { txid: 'fe'.repeat(32), vout: 0 };
const BUYER_COIN = { txid: 'ab'.repeat(32), vout: 1 };

function scriptOf(address: string): Uint8Array {
  return btc.OutScript.encode(btc.Address().decode(address));
}
const PAYMENT = scriptOf(BIP84_FIRST_ADDRESS);
const ORDINALS = scriptOf(BIP86_FIRST_ADDRESS);
const BUYER = scriptOf(BIP84_SECOND_ADDRESS);

type CoinFields = Pick<
  Parameters<btc.Transaction['addInput']>[0],
  'witnessUtxo' | 'nonWitnessUtxo'
>;
function valued(script: Uint8Array, sats: number): CoinFields {
  return { witnessUtxo: { script, amount: BigInt(sats) } };
}

/** A bid as a buyer sends it: the cat's coin unsigned, the buyer's coin final. */
function bidFor(cat: CoinFields, isCatFirst = true): Uint8Array {
  const tx = new btc.Transaction({ lockTime: 21 });
  const coins = [
    { txid: CAT_COIN.txid, index: CAT_COIN.vout, ...cat },
    { txid: BUYER_COIN.txid, index: BUYER_COIN.vout, ...valued(BUYER, 200_000) },
  ];
  for (const coin of isCatFirst ? coins : coins.reverse()) tx.addInput(coin);
  tx.addOutput({ script: BUYER, amount: BigInt(COIN_SATS) });
  tx.addOutput({ script: PAYMENT, amount: BigInt(PRICE_SATS + COIN_SATS) });
  const finalScriptWitness = [new Uint8Array([0x30, 0x01]), new Uint8Array(33)];
  tx.updateInput(isCatFirst ? 1 : 0, { finalScriptWitness });
  return tx.toPSBT();
}

function validate(psbt: Uint8Array) {
  const id = CAT_COIN.txid;
  return validateAcceptBid(
    {
      intent: {
        bidPsbt: hex.encode(psbt),
        expectedCatId: id,
        expectedCatIds: [id],
        expectedInscriptionIds: [],
        expectedPriceSats: PRICE_SATS,
        expectedSellerUtxo: CAT_COIN,
      },
      psbtBytes: psbt,
      expectedSellerPaymentAddress: BIP84_FIRST_ADDRESS,
      network: 'mainnet',
    },
    validateBidPsbtWithSdk
  );
}

async function withKeys<T>(run: (account: AccountSigning) => T): Promise<T> {
  const { local, session } = areas(await storedRoot());
  const account = { accountId: `${FINGERPRINT}:0`, network: 'mainnet' as const };
  return withAccountKeys({ local, session }, account, keys => Promise.resolve(run(keys)));
}

describe('the coin of the cat in a bid to accept', () => {
  it('stands at input 0', () => {
    const cat = valued(ORDINALS, COIN_SATS);
    expect(validate(bidFor(cat))).toMatchObject({ ok: true, sellerInputValueSats: COIN_SATS });
    expect(validate(bidFor(cat, false))).toMatchObject({
      ok: false,
      reason: 'missing-seller-input',
    });
  });

  it('has its value in a segwit v0 signature: valid for that value alone', async () => {
    const { signed, publicKey } = await withKeys(account => ({
      signed: account.signInputs(bidFor(valued(PAYMENT, OTHER_SATS)), [0]),
      publicKey: hex.decode(account.paymentPublicKey),
    }));
    const [[signedBy, signature]] = signed.getInput(0).partialSig ?? [];
    expect(signedBy).toEqual(publicKey);
    const { script } = btc.p2pkh(publicKey);
    function isValidFor(sats: number) {
      const hash = signed.preimageWitnessV0(0, script, btc.SigHash.ALL, BigInt(sats));
      const decoded = bitcoinScript.signature.decode(Buffer.from(signature));
      return ecc.verify(hash, publicKey, decoded.signature, true);
    }
    expect([isValidFor(OTHER_SATS), isValidFor(COIN_SATS)]).toEqual([true, false]);
  });

  it('has its value in a taproot signature: valid for that value alone', async () => {
    const signed = await withKeys(account =>
      account.signInputs(bidFor(valued(ORDINALS, OTHER_SATS)), [0])
    );
    const signature = signed.getInput(0).tapKeySig ?? new Uint8Array();
    expect(signature).toHaveLength(64);
    function isValidFor(sats: number) {
      const amounts = [BigInt(sats), 200_000n];
      const hash = signed.preimageWitnessV1(0, [ORDINALS, BUYER], btc.SigHash.DEFAULT, amounts);
      // The output key is what follows OP_1 and the push in the script.
      return ecc.verifySchnorr(hash, ORDINALS.slice(2), signature);
    }
    expect([isValidFor(OTHER_SATS), isValidFor(COIN_SATS)]).toEqual([true, false]);
  });
});

describe('a cat on a P2PKH address, whose signature has no value in it', () => {
  /** The account's own payment key behind a P2PKH script. */
  async function ownLegacyScript() {
    return btc.p2pkh(await withKeys(account => hex.decode(account.paymentPublicKey))).script;
  }
  /** A previous transaction as a PSBT carries it, without the signature of its own input. */
  function parentPaying(script: Uint8Array): Uint8Array {
    const parent = new btc.Transaction();
    parent.addInput({ txid: '11'.repeat(32), index: 0 });
    parent.addOutput({ script, amount: BigInt(COIN_SATS) });
    return parent.unsignedTx;
  }

  it('is refused by the validator when the bid gives no value beside the previous transaction', async () => {
    const nonWitnessUtxo = parentPaying(await ownLegacyScript());
    expect(validate(bidFor({ nonWitnessUtxo }))).toMatchObject({
      ok: false,
      reason: 'wrong-seller-input-value',
    });
  });

  it.each(['with', 'without'])(
    'is not signed %s a previous transaction, in the window or by an agent',
    async parent => {
      const script = await ownLegacyScript();
      const nonWitnessUtxo = parentPaying(script);
      const psbt = bidFor({
        ...valued(script, COIN_SATS),
        ...(parent === 'with' ? { nonWitnessUtxo } : {}),
      });
      await expect(withKeys(account => account.signInputs(psbt, [0]))).rejects.toEqual(
        new KeyAccessError('unsupported-input')
      );
      // What the window asks for the key of input 0, before it signs.
      const config = getAssumedZeroIndexSigningConfig({
        psbt,
        network: 'mainnet',
        indexesToSign: [0],
      });
      expect(() => config.forAccountIndex(0)).toThrow('Unable to infer payment type');
    }
  );
});
