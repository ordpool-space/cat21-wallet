import { formatSatsWithFiat } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { highFeeCopy, highFeeFrom, highFeeOf, veryHighFeeOf } from './high-fee';
import type { PossibleTransaction, PossibleTransactions } from './possible-transactions';

function present(satsPerVbyte: number) {
  return { satsPerVbyte, isPresent: true };
}
function last(satsPerVbyte: number) {
  return { satsPerVbyte, isPresent: false };
}
function transaction(fee: bigint, least: number, stated = least, areOutputsOpen = false) {
  return { fee, areOutputsOpen, vsize: { least, stated } };
}
/** What our signatures allow, for a request without a fee of its own. */
function possibleOf(...highest: PossibleTransaction[]): PossibleTransactions {
  return { highest, growing: [], request: transaction(0n, 1_000) };
}
/** One transaction with this fee, whose size is certain. */
function possibleWith(fee: bigint, vsize: number) {
  return possibleOf(transaction(fee, vsize));
}
type Asked = Parameters<typeof highFeeOf>[0];
function asked(args: Partial<Asked>): Asked {
  const unread = { fastestRate: null, isReading: false, isNamed: false };
  return { psbtHex: '00', possible: null, ...unread, ...args };
}

describe('a very high fee', () => {
  it('has its limits', () => {
    expect(highFeeFrom).toEqual({
      timesFastestRate: 10,
      satsPerVbyteWithoutRate: 200,
      sats: 20_000n,
    });
  });

  it.each([
    ['above ten times the fastest rate', 20_001n, 200, present(10), true],
    ['at ten times the fastest rate', 20_000n, 200, present(10), false],
    ['at the least amount', 20_000n, 100, present(10), true],
    ['below the least amount', 19_999n, 100, present(10), false],
    ['at a rate below one', 20_000n, 10_000, present(0.1), true],
    ['below ten times a high present rate', 190_000n, 100, present(200), false],
    ['at 200 sat/vB, without any rate', 20_000n, 100, null, false],
    ['above 200 sat/vB, without any rate', 20_001n, 100, null, true],
    ['below the least amount, without any rate', 19_999n, 50, null, false],
    ['below the least amount, with the last known rate', 19_999n, 100, last(10), false],
    ['at ten times the last known rate', 20_000n, 200, last(10), false],
    ['above ten times the last known rate', 20_001n, 200, last(10), true],
    ['at the highest rate to enter, with a high last rate', 100_000n, 100, last(200), false],
    ['above the highest rate to enter, with a high last rate', 100_001n, 100, last(200), true],
  ])('%s', (_, fee, vsize, fastestRate, expected) => {
    const possible = possibleWith(fee, vsize);
    expect(veryHighFeeOf(possible, fastestRate)?.fee).toBe(expected ? fee : undefined);
    expect(highFeeOf(asked({ possible, fastestRate }))?.fee).toBe(expected ? fee : undefined);
  });

  it.each([
    ['at both sizes', 100, 100, 'at the stated size'],
    ['above the limit at the least size only', 99, 100, 'at the least size'],
    ['at the limit at both sizes', 100, 101, null],
  ])('is told apart by size: %s', (_, least, stated, expected) => {
    // At 200 sat/vB, the limit without any rate.
    const fee = expected === null ? 20_000n : 200n * BigInt(stated) + (stated > least ? 0n : 1n);
    const high = highFeeOf(asked({ possible: possibleOf(transaction(fee, least, stated)) }));
    const seen = high && high.comparison === 'size-not-checked';
    expect(seen).toBe(expected === null ? null : expected === 'at the least size');
  });

  describe('when several are possible', () => {
    /** The amount and the sentence of the box at 200 sat/vB, the limit without any rate. */
    function boxOf(possible: PossibleTransactions) {
      const high = highFeeOf(asked({ possible }));
      return high && [high.fee, high.comparison];
    }
    const high = transaction(30_000n, 130);
    const usual = transaction(33_000n, 188);

    it('needs one our signatures allow that is very high', () => {
      expect(highFeeOf(asked({}))).toBeNull();
      expect(boxOf(possibleOf())).toBeNull();
      expect(boxOf(possibleOf(usual, transaction(19_999n, 10)))).toBeNull();
      expect(boxOf({ ...possibleOf(usual), request: high })).toBeNull();
    });

    it('names the highest amount, whichever of them is very high', () => {
      expect(boxOf(possibleOf(high, usual))).toEqual([33_000n, 'other-is-high']);
      expect(boxOf(possibleOf(usual, high))).toEqual([33_000n, 'other-is-high']);
      expect(boxOf(possibleOf(high, transaction(29_000n, 188)))).toEqual([30_000n, 'no-rate']);
      const atLeastSize = transaction(80_000n, 100, 1_000);
      expect(boxOf(possibleOf(high, atLeastSize))).toEqual([80_000n, 'size-not-checked']);
      expect(boxOf(possibleOf(atLeastSize, transaction(90_000n, 1_000)))).toEqual([
        90_000n,
        'other-is-high',
      ]);
    });

    it('never names less than the fee of the request', () => {
      expect(boxOf({ ...possibleOf(high), request: usual })).toEqual([33_000n, 'other-is-high']);
      expect(boxOf({ ...possibleOf(high), request: transaction(40_000n, 100) })).toEqual([
        40_000n,
        'no-rate',
      ]);
    });

    it('says that the outputs are open when that amount is as high as any', () => {
      const open = transaction(30_000n, 130, 130, true);
      expect(boxOf(possibleOf(high, open))).toEqual([30_000n, 'outputs-open']);
      expect(boxOf(possibleOf(open, usual))).toEqual([33_000n, 'other-is-high']);
      expect(boxOf(possibleOf(high, { ...usual, areOutputsOpen: true }))).toEqual([
        33_000n,
        'outputs-open',
      ]);
    });

    it('has the surest sentence for the same amount', () => {
      const [stated, least, none] = [
        transaction(30_000n, 100),
        transaction(30_000n, 100, 1_000),
        transaction(30_000n, 1_000),
      ];
      expect(boxOf(possibleOf(none, least, stated))).toEqual([30_000n, 'no-rate']);
      expect(boxOf(possibleOf(none, least))).toEqual([30_000n, 'size-not-checked']);
    });

    it.each([
      [
        'at one of its points',
        [
          [30_000, 130],
          [33_000, 188],
        ],
        true,
      ],
      [
        'at none of them',
        [
          [25_000, 130],
          [33_000, 188],
        ],
        false,
      ],
      [
        'at too low a fee only',
        [
          [19_999, 20],
          [33_000, 188],
        ],
        true,
      ],
      [
        'where the fee is just high enough',
        [
          [19_000, 60],
          [40_000, 800],
        ],
        true,
      ],
      [
        'just not there',
        [
          [19_000, 60],
          [40_000, 1_100],
        ],
        false,
      ],
      [
        'at too low a fee, and is never high enough',
        [
          [10_000, 20],
          [19_999, 30],
        ],
        false,
      ],
    ])('has a box when the fee grows and is very high %s', (_, points, isThere) => {
      const growing = [[[-10_000, 41], ...points].map(([fee, vsize]) => ({ fee, vsize }))];
      const box = boxOf({ ...possibleOf(transaction(50_000n, 1_000)), growing });
      expect(box).toEqual(isThere ? [50_000n, 'other-is-high'] : null);
    });
  });

  it('has a box for this request and this very sentence', () => {
    const args = asked({ possible: possibleWith(50_000n, 100), fastestRate: present(10) });
    const token = highFeeOf(args)?.token;
    expect(token).toMatch(/^[\da-f]{64}$/u);
    expect(highFeeOf({ ...args, isReading: true })?.token).toBe(token);
    const others = [
      { psbtHex: '01' },
      { possible: possibleWith(50_001n, 100) },
      {
        possible: possibleOf(transaction(50_000n, 100, 5_000)),
      },
      { possible: possibleOf(transaction(50_000n, 100, 100, true)) },
      { possible: possibleOf(transaction(50_000n, 1_000), transaction(40_000n, 50)) },
      { fastestRate: present(20) },
      { fastestRate: last(10) },
      { fastestRate: last(10), isReading: true },
      { isNamed: true },
    ].map(other => highFeeOf({ ...args, ...other })?.token);
    expect(others).not.toContain(undefined);
    expect(new Set([token, ...others]).size).toBe(others.length + 1);
  });

  it('says how many times a fast confirmation it costs, when that is known', () => {
    const args = asked({ possible: possibleWith(1_234_567n, 200) });
    expect(highFeeOf({ ...args, fastestRate: present(5) })?.comparison).toBe(1235);
    const atStatedSize = possibleOf(transaction(1_234_567n, 100, 200));
    expect(
      highFeeOf({ ...args, possible: atStatedSize, fastestRate: present(5) })?.comparison
    ).toBe(1235);
    for (const fastestRate of [null, last(5)]) {
      expect(highFeeOf({ ...args, fastestRate, isReading: true })?.comparison).toBe('reading');
      expect(highFeeOf({ ...args, fastestRate })?.comparison).toBe('no-rate');
    }
  });

  it('is what others can make of it, with one sentence for every rate and size', () => {
    const open = possibleOf(transaction(65_000n, 100, 100, true));
    const large = possibleOf(transaction(65_000n, 100, 50_000, true));
    const boxes = [
      asked({ possible: open, fastestRate: present(10) }),
      asked({ possible: open, fastestRate: last(10), isReading: true }),
      asked({ possible: open }),
      asked({ possible: large }),
    ].map(highFeeOf);
    expect(boxes.map(box => box?.comparison)).toEqual(Array(4).fill('outputs-open'));
    expect(new Set(boxes.map(box => box?.token)).size).toBe(1);
    expect(
      highFeeCopy.warning(formatSatsWithFiat(65_000n, 59_273, { currency: 'USD' }), {
        comparison: 'outputs-open',
        isNamed: false,
      })
    ).toBe(
      'Up to 65\u00a0000\u00a0sats ($38.53) of your coins could go to the fee: this signature does not fix all outputs.'
    );
  });

  it('has a sentence for each case', () => {
    const amount = formatSatsWithFiat(1_234_567n, 59_273, { currency: 'USD' });
    function sentences(isNamed: boolean) {
      return ([1235, 'reading', 'no-rate', 'size-not-checked', 'other-is-high'] as const).map(
        comparison => highFeeCopy.warning(amount, { comparison, isNamed })
      );
    }
    const sizeNotChecked =
      'The fee may be very high: 1\u00a0234\u00a0567\u00a0sats ($731.76). The size of this transaction could not be checked.';
    const upTo = 'The fee may be very high: up to 1\u00a0234\u00a0567\u00a0sats ($731.76).';
    expect(sentences(false)).toEqual([
      'The fee is very high: 1\u00a0234\u00a0567\u00a0sats ($731.76), about 1,235 times what a fast confirmation costs right now.',
      'The fee is very high: 1\u00a0234\u00a0567\u00a0sats ($731.76).',
      'The fee is very high: 1\u00a0234\u00a0567\u00a0sats ($731.76). The current fee rate could not be read.',
      sizeNotChecked,
      upTo,
    ]);
    expect(sentences(true)).toEqual([
      'The fee the request names is very high: 1\u00a0234\u00a0567\u00a0sats ($731.76), about 1,235 times what a fast confirmation costs right now.',
      'The fee the request names is very high: 1\u00a0234\u00a0567\u00a0sats ($731.76).',
      'The fee the request names is very high: 1\u00a0234\u00a0567\u00a0sats ($731.76). The current fee rate could not be read.',
      sizeNotChecked,
      upTo,
    ]);
  });
});
