import * as nobleSecp from '@noble/secp256k1';
import * as btc from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import {
  foreignKey,
  psbtOf,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';
import { script as bitcoinScript } from 'bitcoinjs-lib';

import { carriesOwnSignature, existingSignatureCopy } from './existing-signature';

const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
const txid = 'ab'.repeat(32);
const amount = 5_000n;

type Input = Parameters<btc.Transaction['addInput']>[0];
function own(script: Uint8Array, extra: Input = {}): Input {
  return { txid, index: 0, witnessUtxo: { script, amount }, ...extra };
}
function xOnly(publicKey: Uint8Array) {
  return publicKey.slice(1);
}
const policy = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, segwitKey.publicKey]));
const wrapped = btc.p2sh(btc.p2wpkh(segwitKey.publicKey));
const leaf = btc.p2tr(
  xOnly(foreignKey.publicKey),
  btc.p2tr_pk(xOnly(taprootKey.publicKey)),
  undefined,
  true
);

const { ALL, DEFAULT, SINGLE_ANYONECANPAY } = btc.SigHash;
const inputs: [string, Input, Uint8Array, btc.SigHash][] = [
  ['payment address', own(segwitPayment().script), segwitKey.privateKey, ALL],
  [
    'payment address, another sighash type',
    own(segwitPayment().script, { sighashType: SINGLE_ANYONECANPAY }),
    segwitKey.privateKey,
    SINGLE_ANYONECANPAY,
  ],
  [
    'wrapped payment key',
    own(wrapped.script, { redeemScript: wrapped.redeemScript }),
    segwitKey.privateKey,
    ALL,
  ],
  [
    'P2WSH policy',
    own(policy.script, { witnessScript: policy.witnessScript }),
    segwitKey.privateKey,
    ALL,
  ],
  [
    'ordinals address',
    own(taprootPayment().script, { tapInternalKey: xOnly(taprootKey.publicKey) }),
    taprootKey.privateKey,
    DEFAULT,
  ],
  [
    'ordinals address, another sighash type',
    own(taprootPayment().script, {
      tapInternalKey: xOnly(taprootKey.publicKey),
      sighashType: ALL,
    }),
    taprootKey.privateKey,
    ALL,
  ],
  [
    'taproot leaf',
    own(leaf.script, {
      tapInternalKey: leaf.tapInternalKey,
      tapMerkleRoot: leaf.tapMerkleRoot,
      tapLeafScript: leaf.tapLeafScript,
    }),
    taprootKey.privateKey,
    DEFAULT,
  ],
];
const foreign: Input = {
  txid: 'cd'.repeat(32),
  index: 1,
  witnessUtxo: { script: btc.p2wpkh(foreignKey.publicKey).script, amount },
};

type Signatures = Pick<TransactionInput, 'partialSig' | 'tapKeySig' | 'tapScriptSig'>;
function signaturesOf(tx: btc.Transaction): Signatures {
  const { partialSig, tapKeySig, tapScriptSig } = tx.getInput(0);
  return {
    ...(partialSig && { partialSig }),
    ...(tapKeySig && { tapKeySig }),
    ...(tapScriptSig && { tapScriptSig }),
  };
}
function signed(input: Input, privateKey: Uint8Array, sighash: btc.SigHash) {
  const tx = psbtOf([input, foreign]);
  tx.signIdx(privateKey, 0, [sighash]);
  return btc.Transaction.fromPSBT(tx.toPSBT());
}

describe('a signature of ours that a request already carries', () => {
  it.each(inputs)('counts as signed when it is valid: %s', (_, input, privateKey, sighash) => {
    expect(carriesOwnSignature(psbtOf([input, foreign]), 0, keys)).toBe(false);
    expect(carriesOwnSignature(signed(input, privateKey, sighash), 0, keys)).toBe(true);
  });

  it.each(inputs)(
    'is an error when it was made for another transaction: %s',
    (_, input, privateKey, sighash) => {
      const tx = psbtOf([input, foreign]);
      const other = psbtOf([{ ...input, index: 7 }, foreign]);
      other.signIdx(privateKey, 0, [sighash]);
      tx.updateInput(0, signaturesOf(other), true);
      expect(() => carriesOwnSignature(tx, 0, keys)).toThrow(existingSignatureCopy.invalid(0));
    }
  );

  describe('on a legacy input', () => {
    const { script } = btc.p2pkh(segwitKey.publicKey);
    const parent = new btc.Transaction();
    parent.addInput({ ...foreign, index: 3 });
    parent.addOutput({ script, amount });
    parent.sign(foreignKey.privateKey);
    parent.finalize();
    const input: Input = { txid: parent.id, index: 0, nonWitnessUtxo: parent.extract() };

    it.each([ALL, SINGLE_ANYONECANPAY])('counts as signed when it is valid (%i)', sighashType => {
      const tx = signed({ ...input, sighashType }, segwitKey.privateKey, sighashType);
      expect(carriesOwnSignature(tx, 0, keys)).toBe(true);
    });

    it('is an error when it was made for another transaction', () => {
      const tx = psbtOf([input, foreign]);
      const other = signed({ ...input, sequence: 7 }, segwitKey.privateKey, ALL);
      tx.updateInput(0, signaturesOf(other), true);
      expect(() => carriesOwnSignature(tx, 0, keys)).toThrow(existingSignatureCopy.invalid(0));
    });

    it('cannot be checked without the parent transaction', () => {
      const tx = psbtOf([own(script, { txid: parent.id }), foreign]);
      expect(carriesOwnSignature(tx, 0, keys)).toBe(false);
      tx.updateInput(0, signaturesOf(signed(input, segwitKey.privateKey, ALL)), true);
      expect(() => carriesOwnSignature(tx, 0, keys)).toThrow(
        'Input 1 carries a signature of this wallet that cannot be checked without the transaction its coin comes from, so nothing was signed.'
      );
    });
  });

  it.each(inputs)('counts when the input is final already: %s', (_, input, privateKey, sighash) => {
    const tx = signed(input, privateKey, sighash);
    tx.finalizeIdx(0);
    expect(carriesOwnSignature(btc.Transaction.fromPSBT(tx.toPSBT()), 0, keys)).toBe(true);
  });

  it('counts one made with another nonce', async () => {
    const { script } = segwitPayment();
    const tx = psbtOf([own(script), foreign]);
    const digest = tx.preimageWitnessV0(0, btc.p2pkh(segwitKey.publicKey).script, ALL, amount);
    const signature = await nobleSecp.signAsync(digest, segwitKey.privateKey, {
      extraEntropy: new Uint8Array(32).fill(9),
    });
    const encoded = bitcoinScript.signature.encode(Buffer.from(signature.toCompactRawBytes()), ALL);
    tx.updateInput(0, { partialSig: [[segwitKey.publicKey, Uint8Array.from(encoded)]] }, true);
    expect(carriesOwnSignature(tx, 0, keys)).toBe(true);
  });

  it('is not the signature of a co-signer, valid or not', () => {
    const input = own(policy.script, { witnessScript: policy.witnessScript });
    expect(carriesOwnSignature(signed(input, foreignKey.privateKey, ALL), 0, keys)).toBe(false);
  });

  it('is an error when it cannot be decoded', () => {
    const tx = psbtOf([own(segwitPayment().script), foreign]);
    tx.updateInput(0, { partialSig: [[segwitKey.publicKey, Uint8Array.of(1, 2, 3)]] }, true);
    expect(() => carriesOwnSignature(tx, 0, keys)).toThrow(existingSignatureCopy.invalid(0));
  });
});
