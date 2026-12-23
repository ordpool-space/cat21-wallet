import { hexToBytes } from '@noble/hashes/utils';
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

import { finishedTransactionOf, txidBeforeSigning } from './finished-transaction';

const txid = 'ab'.repeat(32);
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

describe('a transaction a site could send as it is', () => {
  it.each([
    ['without a type', undefined],
    ['ALL', btc.SigHash.ALL],
  ])('has every input signed for all of it: %s', (_label, sighashType) => {
    const tx = signed(sighashType);
    const finished = finishedTransactionOf(tx);
    if (!finished) throw new Error('expected a finished transaction');
    const { id, inputsLength } = btc.Transaction.fromRaw(hexToBytes(finished));
    expect({ id, inputsLength }).toEqual({ id: txidBeforeSigning(tx), inputsLength: 2 });
    // The PSBT the site gets stays as it was signed.
    expect(tx.isFinal).toBe(false);
  });

  it.each([
    ['ALL with ANYONECANPAY', btc.SigHash.ALL_ANYONECANPAY],
    ['SINGLE with ANYONECANPAY', btc.SigHash.SINGLE_ANYONECANPAY],
  ])('is none while a signature leaves something open: %s', (_label, sighashType) => {
    const tx = psbtOf(inputs(sighashType).slice(0, 1));
    tx.signIdx(segwitKey.privateKey, 0, [sighashType]);
    expect(finishedTransactionOf(tx)).toBeNull();
  });

  it('is none while an input lacks a signature', () => {
    const { script } = btc.p2wpkh(foreignKey.publicKey);
    const tx = psbtOf([...inputs(), { txid, index: 2, witnessUtxo: { script, amount } }]);
    tx.signIdx(segwitKey.privateKey, 0);
    tx.signIdx(taprootKey.privateKey, 1);
    expect(finishedTransactionOf(tx)).toBeNull();
  });
});
