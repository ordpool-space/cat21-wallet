import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import {
  foreignKey,
  psbtOf,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';
import { describe, expect, it } from 'vitest';

import { spendOf } from '@shared/cat21/spent-outpoints';

import { transactionToNote, txidBeforeSigning } from './transaction-to-note';

const txid = 'ab'.repeat(32);
const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
const amount = 5_000n;

function inputs(sighashType?: btc.SigHash) {
  const { script, tapInternalKey } = taprootPayment();
  return [
    { txid, index: 0, sighashType, witnessUtxo: { script: segwitPayment().script, amount } },
    { txid, index: 1, sighashType, witnessUtxo: { script, amount }, tapInternalKey },
  ];
}
function signed(sighashType?: btc.SigHash) {
  const tx = psbtOf(inputs(sighashType));
  const allowed = sighashType === undefined ? undefined : [sighashType];
  tx.signIdx(segwitKey.privateKey, 0, allowed);
  tx.signIdx(taprootKey.privateKey, 1, allowed);
  return tx;
}

/** The coin at `position`, as a note names it. */
function coinOf(tx: btc.Transaction, position: number) {
  const { txid: spent, index } = tx.getInput(position);
  return `${bytesToHex(spent ?? new Uint8Array())}:${index}`;
}
const ask = btc.SigHash.SINGLE_ANYONECANPAY;
const sellerKey = btc.p2wpkh(foreignKey.publicKey);
const sellerNested = btc.p2sh(sellerKey);
const seller = { txid: 'cd'.repeat(32), index: 4, sighashType: ask };
const sellers = {
  segwit: { ...seller, witnessUtxo: { script: sellerKey.script, amount: 546n } },
  nested: {
    ...seller,
    redeemScript: sellerNested.redeemScript,
    witnessUtxo: { script: sellerNested.script, amount: 546n },
  },
};
/** A purchase: the seller's coin, then two coins of ours, signed for everything. */
function purchase({ from, isSold }: { from: keyof typeof sellers; isSold: boolean }) {
  const tx = psbtOf(
    [sellers[from], ...inputs()],
    [
      { script: taprootPayment().script, amount: 546n },
      { script: sellerKey.script, amount: 9_000n },
    ]
  );
  if (isSold) tx.signIdx(foreignKey.privateKey, 0, [ask]);
  tx.signIdx(segwitKey.privateKey, 1);
  tx.signIdx(taprootKey.privateKey, 2);
  return tx;
}

describe('what is noted of a transaction a site gets', () => {
  it.each([
    ['without a type', undefined],
    ['ALL', btc.SigHash.ALL],
    ['ALL with ANYONECANPAY', btc.SigHash.ALL_ANYONECANPAY],
    ['NONE', btc.SigHash.NONE],
  ])('is every coin of ours, and the finished transaction: %s', (_label, sighashType) => {
    const tx = signed(sighashType);
    const note = transactionToNote(tx, keys);
    expect(note?.outpoints).toEqual([coinOf(tx, 0), coinOf(tx, 1)]);
    expect(spendOf(note?.rawTx ?? '').txid).toBe(txidBeforeSigning(tx));
    // The PSBT the site gets stays as it was signed.
    expect(tx.isFinal).toBe(false);
  });

  it('is nothing of an ask', () => {
    const tx = psbtOf(inputs(ask).slice(0, 1));
    tx.signIdx(segwitKey.privateKey, 0, [ask]);
    expect(transactionToNote(tx, keys)).toBeNull();
  });

  it('is every coin of ours once one of its signatures is for the whole transaction', () => {
    const [first, second] = inputs();
    const tx = psbtOf([{ ...first, sighashType: ask }, second]);
    tx.signIdx(segwitKey.privateKey, 0, [ask]);
    tx.signIdx(taprootKey.privateKey, 1);
    expect(transactionToNote(tx, keys)?.outpoints).toEqual([coinOf(tx, 0), coinOf(tx, 1)]);
  });

  it('is the same while a signature of somebody else is missing', () => {
    const [first, second] = inputs();
    const tx = psbtOf([{ ...first, sighashType: ask }, second, sellers.segwit]);
    tx.signIdx(segwitKey.privateKey, 0, [ask]);
    expect(transactionToNote(tx, keys)).toBeNull();
    tx.signIdx(taprootKey.privateKey, 1);
    expect(transactionToNote(tx, keys)?.outpoints).toEqual([coinOf(tx, 0), coinOf(tx, 1)]);
  });

  it('is the coin of an ask the buyer has signed for already', () => {
    const buyer = { txid, index: 7, witnessUtxo: { script: sellerKey.script, amount } };
    const tx = psbtOf([...inputs(ask).slice(0, 1), buyer]);
    tx.signIdx(segwitKey.privateKey, 0, [ask]);
    expect(transactionToNote(tx, keys)).toBeNull();
    tx.signIdx(foreignKey.privateKey, 1);
    expect(transactionToNote(tx, keys)?.outpoints).toEqual([coinOf(tx, 0)]);
  });

  it('is the coin of ours that came signed or final, and nothing without one', () => {
    const [first, second] = inputs();
    const tx = psbtOf([sellers.segwit, first, second]);
    expect(transactionToNote(tx, keys)).toBeNull();
    tx.signIdx(segwitKey.privateKey, 1);
    tx.signIdx(taprootKey.privateKey, 2);
    tx.finalizeIdx(1);
    tx.finalizeIdx(2);
    expect(transactionToNote(tx, keys)?.outpoints).toEqual([coinOf(tx, 1), coinOf(tx, 2)]);
  });
});

describe('what is noted of a purchase', () => {
  it.each(['segwit', 'nested'] as const)('is our coins, the seller has signed first: %s', from => {
    const tx = purchase({ from, isSold: true });
    const note = transactionToNote(tx, keys);
    expect(note?.outpoints).toEqual([coinOf(tx, 1), coinOf(tx, 2)]);
    const finished = btc.Transaction.fromPSBT(tx.toPSBT(), { allowUnknownInputs: true });
    finished.finalize();
    expect(note?.rawTx).toBe(finished.hex);
    // The script of a nested coin is part of the id.
    expect(spendOf(note?.rawTx ?? '').txid === txidBeforeSigning(tx)).toBe(from === 'segwit');
  });

  it.each(['segwit', 'nested'] as const)(
    'is our coins, the seller has not signed yet: %s',
    from => {
      const tx = purchase({ from, isSold: false });
      const note = transactionToNote(tx, keys);
      expect(note?.outpoints).toEqual([coinOf(tx, 1), coinOf(tx, 2)]);
      expect(spendOf(note?.rawTx ?? '').txid).toBe(txidBeforeSigning(tx));
    }
  );
});
