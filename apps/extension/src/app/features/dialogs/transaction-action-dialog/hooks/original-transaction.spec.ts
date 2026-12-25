import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { describe, expect, it } from 'vitest';

import { spendOf } from '@shared/cat21/spent-outpoints';

import { type CoinOfInput, isSignedByThisWallet, readOriginal } from './original-transaction';
import {
  generatorKey,
  generatorPayment,
  generatorPublicKey,
  rewritten,
  signedTransaction,
} from './original-transaction.fixtures';

const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const OWN = generatorPayment.address ?? '';
const first = { txid: 'a1'.repeat(32), vout: 1, value: 40_000 };
const second = { txid: 'b2'.repeat(32), vout: 0, value: 30_000 };
const outputs = [
  { address: RECIPIENT, value: 20_000 },
  { address: OWN, value: 49_000 },
];
const otherKey = hex.decode('2'.padStart(64, '0'));
const otherPublicKey = pubECDSA(otherKey);

function coinOf({ value }: { value: number }): CoinOfInput {
  return { script: generatorPayment.script, valueSats: value, publicKey: generatorPublicKey };
}
function isOurs(rawTx: string, coins = [coinOf(first), coinOf(second)]) {
  return isSignedByThisWallet(readOriginal(rawTx, btc.NETWORK), coins);
}

const both = signedTransaction({ inputs: [first, second], outputs });
const single = signedTransaction({ inputs: [first], outputs: [outputs[0]] });

describe('a waiting transaction is read from its bytes', () => {
  it('with its inputs, recipients, amounts, locktime and size', () => {
    const { rawTx, txid } = signedTransaction({ inputs: [first, second], outputs, locktime: 21 });
    const original = readOriginal(rawTx, btc.NETWORK);
    expect(original).toMatchObject({ txid, version: 2, locktime: 21 });
    expect(original.txid).toBe(spendOf(rawTx).txid);
    expect(original.inputs.map(input => [input.txid, input.vout, input.sequence])).toEqual([
      [first.txid, first.vout, 0xfffffffd],
      [second.txid, second.vout, 0xfffffffd],
    ]);
    expect(original.outputs.map(output => [output.address, output.valueSats])).toEqual([
      [RECIPIENT, 20_000],
      [OWN, 49_000],
    ]);
    expect(original.weight).toBe(btc.Transaction.fromRaw(hex.decode(rawTx)).weight);
  });

  it('with no address for an output that pays none', () => {
    const rawTx = rewritten(both.rawTx, tx => ({
      outputs: [{ amount: 0n, script: hex.decode('6a0101') }, ...tx.outputs],
    }));
    const [data] = readOriginal(rawTx, btc.NETWORK).outputs;
    expect(data).toMatchObject({ address: null, valueSats: 0 });
  });

  it.each(['', 'zz', '0200', `${both.rawTx}00`])('and not from bytes that are none', rawTx => {
    expect(() => readOriginal(rawTx, btc.NETWORK)).toThrow();
  });
});

describe('a transaction this wallet signed whole', () => {
  it('is known by its signatures, with one input and with two', () => {
    expect(isOurs(single.rawTx, [coinOf(first)])).toBe(true);
    expect(isOurs(both.rawTx)).toBe(true);
  });

  it('is not one without a signature', () => {
    const unsigned = rewritten(both.rawTx, tx => ({
      segwitFlag: false,
      witnesses: undefined,
      inputs: tx.inputs,
    }));
    expect(readOriginal(unsigned, btc.NETWORK).txid).toBe(both.txid);
    expect(isOurs(unsigned)).toBe(false);
  });

  it.each([0, 1])('is not one with input %i unsigned', position => {
    const rawTx = rewritten(both.rawTx, tx => ({
      witnesses: tx.witnesses?.map((witness, at) => (at === position ? [] : witness)),
    }));
    expect(isOurs(rawTx)).toBe(false);
  });

  it.each([0, 1])('is not one with the witness of input %i on both', position => {
    const rawTx = rewritten(both.rawTx, tx => ({
      witnesses: tx.witnesses?.map(() => tx.witnesses?.[position] ?? []),
    }));
    expect(isOurs(rawTx)).toBe(false);
  });

  it.each([
    ['the first', [coinOf({ value: 39_999 }), coinOf(second)]],
    ['the second', [coinOf(first), coinOf({ value: 30_001 })]],
  ])('is not one when %s coin has another amount', (_label, coins) => {
    expect(isOurs(both.rawTx, coins)).toBe(false);
  });

  it('is not one for fewer or more coins than it spends', () => {
    expect(isOurs(both.rawTx, [coinOf(first)])).toBe(false);
    expect(isOurs(single.rawTx)).toBe(false);
    expect(isOurs(single.rawTx, [])).toBe(false);
  });

  it.each([
    ['NONE', btc.SigHash.NONE],
    ['SINGLE', btc.SigHash.SINGLE],
    ['ALL|ANYONECANPAY', btc.SigHash.ALL_ANYONECANPAY],
    ['NONE|ANYONECANPAY', btc.SigHash.NONE_ANYONECANPAY],
    ['SINGLE|ANYONECANPAY', btc.SigHash.SINGLE_ANYONECANPAY],
  ])('is not one with signatures of the kind %s', (_label, sighash) => {
    expect(isOurs(signedTransaction({ inputs: [first, second], outputs, sighash }).rawTx)).toBe(
      false
    );
  });

  it('is not one whose signature is changed, or for another transaction', () => {
    const changed = rewritten(both.rawTx, tx => ({
      outputs: tx.outputs.map(output => ({ ...output, amount: output.amount - 1n })),
    }));
    expect(isOurs(changed)).toBe(false);
    const relocked = rewritten(both.rawTx, () => ({ lockTime: 21 }));
    expect(isOurs(relocked)).toBe(false);
  });

  it('is not one of another key, whichever of the two the wallet has', () => {
    const coins = [coinOf(first), { ...coinOf(second), publicKey: otherPublicKey }];
    expect(isOurs(both.rawTx, coins)).toBe(false);
    const foreign = rewritten(both.rawTx, tx => ({
      witnesses: tx.witnesses?.map(([signature]) => [signature, otherPublicKey]),
    }));
    expect(isOurs(foreign)).toBe(false);
  });

  it('is not one with a third item in a witness, or without the key', () => {
    function withWitness(change: (witness: Uint8Array[]) => Uint8Array[]) {
      return rewritten(both.rawTx, tx => ({
        witnesses: tx.witnesses?.map((witness, at) => (at === 1 ? change(witness) : witness)),
      }));
    }
    expect(isOurs(withWitness(witness => [...witness, new Uint8Array([1])]))).toBe(false);
    expect(isOurs(withWitness(([signature]) => [signature]))).toBe(false);
  });

  it('is not one with something in the script of an input', () => {
    const rawTx = rewritten(both.rawTx, tx => ({
      inputs: tx.inputs.map(input => ({ ...input, finalScriptSig: new Uint8Array([0x51]) })),
    }));
    expect(isOurs(rawTx)).toBe(false);
  });

  const taproot = btc.p2tr(btc.utils.pubSchnorr(generatorKey), undefined, btc.NETWORK);
  const nested = btc.p2sh(generatorPayment, btc.NETWORK);
  it.each([
    ['a taproot coin', taproot.script, { tapInternalKey: taproot.tapInternalKey }],
    ['a nested coin', nested.script, { redeemScript: nested.redeemScript }],
  ])('is not one that spends %s', (_label, script, scripts) => {
    const tx = new btc.Transaction();
    tx.addInput({
      txid: first.txid,
      index: first.vout,
      witnessUtxo: { script, amount: BigInt(first.value) },
      ...scripts,
    });
    tx.addOutputAddress(RECIPIENT, 20_000n, btc.NETWORK);
    tx.sign(generatorKey);
    tx.finalize();
    expect(isOurs(tx.hex, [{ ...coinOf(first), script }])).toBe(false);
    expect(isOurs(tx.hex, [coinOf(first)])).toBe(false);
  });
});
