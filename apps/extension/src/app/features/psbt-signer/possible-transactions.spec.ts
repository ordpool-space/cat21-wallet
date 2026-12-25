import * as btc from '@scure/btc-signer';
import { largeScriptCoin } from '@tests/unit/oversized-inputs';
import {
  foreignKey,
  psbtOf,
  segwitKey,
  segwitPayment,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';
import { describe, expect, it } from 'vitest';

import type { OutputsFixed } from './carried-signatures';
import { type PossibleTransaction, possibleTransactions } from './possible-transactions';
import { signatureScopeOf } from './signature-scope';

const { ALL, ALL_ANYONECANPAY, DEFAULT, SINGLE, SINGLE_ANYONECANPAY } = btc.SigHash;
const ours = taprootPayment().script;
const theirs = btc.p2wpkh(foreignKey.publicKey).script;
const paid = segwitPayment().script;

/**
 * An input: its amount, and for one of ours the type we sign it with, or what an
 * older signature on it fixes, `null` without one.
 */
interface Spent {
  amount: bigint;
  type?: number;
  before?: OutputsFixed | null;
  extra?: Parameters<btc.Transaction['addInput']>[0];
}
function requestOf(spent: Spent[], outputAmounts: bigint[]) {
  const tx = psbtOf(
    spent.map(({ amount, type, before, extra }, index) => {
      const isOurs = type !== undefined || before !== undefined;
      const witnessUtxo = { script: isOurs ? ours : theirs, amount };
      return { txid: 'ab'.repeat(32), index, witnessUtxo, ...extra };
    }),
    outputAmounts.map(amount => ({ script: paid, amount }))
  );
  return {
    tx,
    inputAmounts: spent.map(({ amount }) => amount),
    outputAmounts,
    signed: spent.flatMap(({ type }, position) => {
      const scope = type === undefined ? null : signatureScopeOf(type);
      return scope ? [{ position, scope }] : [];
    }),
    others: spent.flatMap(({ before }, position) =>
      before === undefined ? [] : [{ position, outputs: before }]
    ),
    isProven: () => true,
  };
}
function possible(spent: Spent[], outputAmounts: bigint[]) {
  return possibleTransactions(requestOf(spent, outputAmounts));
}
function feesOf(transactions: PossibleTransaction[]) {
  return transactions.map(({ fee }) => fee);
}
/** Version, lock time, counts and the witness flag; a taproot input; a P2WPKH input; an output. */
const bare = 10.5;
const taproot = 41 + 66 / 4;
const segwit = 41 + (1 + 72 + 34) / 4;
const output = 31;

describe('what the signatures of a request can be used for', () => {
  /** Our coin at position 0, one of somebody else, and two outputs. */
  const amounts = { ours: 70_000n, others: 9_000n, first: 5_000n, second: 60_000n };
  it.each([
    ['DEFAULT', DEFAULT, 14_000n, taproot + segwit + 2 * output, false],
    ['ALL', ALL, 14_000n, taproot + segwit + 2 * output, false],
    ['SINGLE', SINGLE, 65_000n, taproot + segwit + output, true],
    ['ALL with ANYONECANPAY', ALL_ANYONECANPAY, 5_000n, taproot + 2 * output, false],
    ['SINGLE with ANYONECANPAY', SINGLE_ANYONECANPAY, 65_000n, taproot + output, true],
  ])('is measured with what %s fixes', (_, type, fee, size, areOutputsOpen) => {
    const spent = [{ amount: amounts.ours, type }, { amount: amounts.others }];
    const vsize = Math.ceil(bare + size);
    expect(possible(spent, [amounts.first, amounts.second])).toEqual([
      { fee, areOutputsOpen, vsize: { least: vsize, stated: vsize } },
    ]);
  });

  it.each([
    ['ALL', ALL, true],
    ['SINGLE', SINGLE, true],
    ['ALL with ANYONECANPAY', ALL_ANYONECANPAY, false],
    ['SINGLE with ANYONECANPAY', SINGLE_ANYONECANPAY, false],
  ])('has the script of an input of others with %s: %s', (_, type, isThere) => {
    const { script, witnessScript } = largeScriptCoin;
    const large = { witnessUtxo: { script, amount: 330n }, witnessScript };
    const [{ vsize }] = possible(
      [
        { amount: 70_000n, type },
        { amount: 330n, extra: large },
      ],
      [5_000n]
    );
    expect(vsize.least > 25_000).toBe(isThere);
    expect(vsize.stated > 25_000).toBe(isThere);
  });

  it('leaves nothing for the fee of an ask above the value of its coin', () => {
    const ask = { amount: 546n, type: SINGLE_ANYONECANPAY };
    expect(feesOf(possible([ask], [100_000n]))).toEqual([-99_454n]);
    // Two asks in one request, each with its own price.
    expect(feesOf(possible([ask, ask], [100_000n, 50_000n]))).toEqual([-49_454n, -148_908n]);
  });

  it('has only our own coins next to those of others when the outputs are open', () => {
    const sale = [{ amount: 546n, type: SINGLE }, { amount: 1_000_000n }];
    expect(feesOf(possible(sale, [100_000n, 546n, 899_000n]))).toEqual([-99_454n]);
    const [open] = possible([{ amount: 70_000n, type: SINGLE }], [5_000n, 64_000n]);
    expect(open).toMatchObject({ fee: 65_000n, areOutputsOpen: true });
    // Nothing but the output that is fixed: the fee of the request itself.
    const [closed] = possible([{ amount: 70_000n, type: SINGLE }], [5_000n]);
    expect(closed).toMatchObject({ fee: 65_000n, areOutputsOpen: false });
  });

  const shared = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, segwitKey.publicKey]));
  const nested = btc.p2sh(shared);
  const inTree = btc.p2tr(foreignKey.publicKey.slice(1), btc.p2tr_pk(segwitKey.publicKey.slice(1)));
  const { redeemScript, witnessScript = new Uint8Array() } = nested;
  const { tapInternalKey, tapMerkleRoot } = inTree;
  it.each<[string, Uint8Array, Spent['extra'], boolean]>([
    ['P2WPKH', theirs, {}, false],
    ['P2TR', inTree.script, { tapInternalKey }, false],
    ['P2TR with a leaf that is not shown', inTree.script, { tapInternalKey, tapMerkleRoot }, true],
    ['P2WSH', shared.script, { witnessScript }, false],
    ['P2WSH without its script', shared.script, {}, true],
    ['P2WSH with another script', shared.script, { witnessScript: redeemScript }, true],
    ['P2WSH, finished', shared.script, { finalScriptWitness: [witnessScript] }, false],
    ['P2SH', nested.script, { redeemScript, witnessScript }, false],
    ['P2SH without its script', nested.script, {}, true],
    ['P2SH without the inner script', nested.script, { redeemScript }, true],
    ['a script that cannot be read', new Uint8Array([0x4c]), {}, true],
  ])('counts a coin that does not show whose it is: %s', (_, script, extra, isCounted) => {
    const amount = 1_000_000n;
    const other = { amount, extra: { ...extra, witnessUtxo: { script, amount } } };
    const [{ fee }] = possible([{ amount: 546n, type: SINGLE }, other], [100_000n]);
    expect(fee).toBe(isCounted ? 900_546n : -99_454n);
  });

  it('is the whole purchase for a buyer who signs every input and output', () => {
    const spent = [{ amount: 546n }, { amount: 150_000n, type: ALL }];
    expect(feesOf(possible(spent, [100_546n, 546n, 48_954n]))).toEqual([500n]);
  });

  describe('with several signatures of ours', () => {
    it('needs all of them next to one that fixes every input', () => {
      const [first, second, third] = [50_000n, 60_000n, 70_000n];
      function fees(types: [number, number], before?: OutputsFixed | null) {
        const spent = [
          { amount: first, type: types[0] },
          { amount: second, type: types[1] },
          { amount: third, before },
        ];
        return feesOf(possible(spent, [10_000n, 20_000n, 30_000n]));
      }
      expect(fees([ALL, SINGLE])).toEqual([120_000n]);
      expect(fees([SINGLE, SINGLE])).toEqual([80_000n]);
      expect(fees([SINGLE, SINGLE], null)).toEqual([150_000n]);
      expect(fees([SINGLE, SINGLE], 'one')).toEqual([120_000n]);
      expect(fees([SINGLE, SINGLE], 'every')).toEqual([120_000n]);
      expect(fees([SINGLE, SINGLE], 'none')).toEqual([150_000n]);
      expect(fees([SINGLE, SINGLE], 'unknown')).toEqual([150_000n]);
    });

    it('has one with ANYONECANPAY without the others too', () => {
      const spent = [
        { amount: 50_000n, type: ALL },
        { amount: 60_000n, type: SINGLE_ANYONECANPAY },
      ];
      expect(feesOf(possible(spent, [90_000n, 1_000n]))).toEqual([19_000n, 59_000n]);
    });

    it('adds up those with ANYONECANPAY, the ones that leave the most first', () => {
      const three = [20_000n, 90_000n, 50_000n].map(amount => ({ amount, type: ALL_ANYONECANPAY }));
      expect(feesOf(possible(three, [30_000n]))).toEqual([60_000n, 110_000n, 130_000n]);
      const single = [20_000n, 90_000n, 50_000n].map(amount => ({
        amount,
        type: SINGLE_ANYONECANPAY,
      }));
      expect(feesOf(possible(single, [1_000n, 85_000n, 10_000n]))).toEqual([
        40_000n,
        59_000n,
        64_000n,
      ]);
    });

    it.each<[OutputsFixed, bigint[]]>([
      ['every', [119_000n, 60_000n]],
      ['one', [60_000n, 119_000n]],
      ['none', [60_000n, 140_000n]],
      ['unknown', [60_000n, 140_000n]],
    ])('has a coin that is signed already, with a signature that fixes %s', (before, expected) => {
      const spent = [
        { amount: 61_000n, type: SINGLE_ANYONECANPAY },
        { amount: 80_000n, before },
      ];
      expect(feesOf(possible(spent, [1_000n, 21_000n]))).toEqual(expected);
    });
  });

  /** Every set of our signatures somebody can use together, one by one. */
  function everyFeeBySize({ inputAmounts, outputAmounts, signed }: ReturnType<typeof requestOf>) {
    const best = new Map<string, bigint>();
    const loose = signed.filter(({ scope }) => scope.inputs === 'own');
    const sets = Array.from({ length: 2 ** loose.length }, (_, bits) =>
      loose.filter((__, at) => (bits >> at) % 2 === 1)
    ).filter(set => set.length > 0);
    for (const set of sets) {
      const isEvery = set.some(({ scope }) => scope.outputs === 'every');
      const spent = set.reduce((sum, { position }) => sum + inputAmounts[position], 0n);
      const outputs = isEvery ? outputAmounts : set.map(({ position }) => outputAmounts[position]);
      const fee = spent - outputs.reduce((sum, amount) => sum + amount, 0n);
      const size = `${set.length}/${isEvery}`;
      best.set(
        size,
        [best.get(size) ?? fee, fee].reduce((a, b) => (a > b ? a : b))
      );
    }
    return best;
  }

  it('has the highest fee for every number of coins, whatever is signed', () => {
    let state = 21;
    function random(below: number) {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state / 2_147_483_648) * below);
    }
    for (let round = 0; round < 200; round++) {
      const spent = Array.from({ length: 1 + random(5) }, () => ({
        amount: BigInt(1_000 + random(90_000)),
        type: [ALL_ANYONECANPAY, SINGLE_ANYONECANPAY][random(2)],
      }));
      const request = requestOf(
        spent,
        spent.map(() => BigInt(random(60_000)))
      );
      const fees = feesOf(possibleTransactions(request));
      const missed = [...everyFeeBySize(request).values()].filter(fee => !fees.includes(fee));
      expect(missed).toEqual([]);
    }
  });
});
