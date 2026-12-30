import { sha256 } from '@noble/hashes/sha256';

import { type ParentTransaction, isCoinProven, txidOf } from './parent-transaction';

describe('the transaction a coin comes from', () => {
  const [script, other] = [1, 2].map(tag => sha256(Uint8Array.from([tag])));
  const parent: ParentTransaction = {
    version: 2,
    inputs: [],
    outputs: [
      { script: other, amount: 5_000n },
      { script, amount: 5_000n },
    ],
    lockTime: 0,
  };
  const coin = { txid: txidOf(parent), vout: 1, script, amount: 5_000n };

  it('proves the owner and the amount of its own output', () => {
    expect(isCoinProven(parent, coin)).toBe(true);
  });

  it.each([
    ['another script', { ...coin, script: other }],
    ['another amount', { ...coin, amount: 5_001n }],
    ['another output', { ...coin, vout: 0 }],
    ['an output it does not have', { ...coin, vout: 2 }],
    ['another transaction', { ...coin, txid: 'ab'.repeat(32) }],
  ])('proves nothing about %s', (_, described) => {
    expect(isCoinProven(parent, described)).toBe(false);
  });

  it('proves nothing when it is not there', () => {
    expect(isCoinProven(undefined, coin)).toBe(false);
  });
});
