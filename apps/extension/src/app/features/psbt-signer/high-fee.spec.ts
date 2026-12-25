import { describe, expect, it } from 'vitest';

import { highFeeCopy, highFeeFrom, highFeeOf, veryHighFeeOf } from './high-fee';

function present(satsPerVbyte: number) {
  return { satsPerVbyte, isPresent: true };
}
function last(satsPerVbyte: number) {
  return { satsPerVbyte, isPresent: false };
}
/** One transaction with this fee, whose size is certain. */
function possibleWith(fee: bigint, vsize: number) {
  return [{ fee, areOutputsOpen: false, vsize: { least: vsize, stated: vsize } }];
}
type Asked = Parameters<typeof highFeeOf>[0];
function asked(args: Partial<Asked>): Asked {
  const unread = { fastestRate: null, isReading: false, isNamed: false };
  return { psbtHex: '00', possible: [], ...unread, ...args };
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
    const high = highFeeOf(
      asked({ possible: [{ fee, areOutputsOpen: false, vsize: { least, stated } }] })
    );
    const seen = high && high.comparison === 'size-not-checked';
    expect(seen).toBe(expected === null ? null : expected === 'at the least size');
  });

  it('is the highest of those that are very high, at the stated size first', () => {
    function of(fee: bigint, least: number, stated = least) {
      return { fee, areOutputsOpen: false, vsize: { least, stated } };
    }
    const low = of(90_000n, 1_000);
    expect(veryHighFeeOf([low], null)).toBeNull();
    expect(veryHighFeeOf([], null)).toBeNull();
    expect(veryHighFeeOf([of(30_000n, 100), low, of(40_000n, 101), of(35_000n, 90)], null)).toEqual(
      { fee: 40_000n, areOutputsOpen: false, vsize: 101, isAtStatedSize: true }
    );
    const onlyAtLeast = of(80_000n, 100, 1_000);
    expect(veryHighFeeOf([onlyAtLeast, of(30_000n, 100)], null)?.fee).toBe(30_000n);
    expect(veryHighFeeOf([onlyAtLeast, low], null)).toEqual({
      fee: 80_000n,
      areOutputsOpen: false,
      vsize: 100,
      isAtStatedSize: false,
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
        possible: [{ fee: 50_000n, areOutputsOpen: false, vsize: { least: 100, stated: 5_000 } }],
      },
      { possible: [{ ...possibleWith(50_000n, 100)[0], areOutputsOpen: true }] },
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
    const atStatedSize = [
      { fee: 1_234_567n, areOutputsOpen: false, vsize: { least: 100, stated: 200 } },
    ];
    expect(
      highFeeOf({ ...args, possible: atStatedSize, fastestRate: present(5) })?.comparison
    ).toBe(1235);
    for (const fastestRate of [null, last(5)]) {
      expect(highFeeOf({ ...args, fastestRate, isReading: true })?.comparison).toBe('reading');
      expect(highFeeOf({ ...args, fastestRate })?.comparison).toBe('no-rate');
    }
  });

  it('is what others can make of it, with one sentence for every rate and size', () => {
    const open = [{ fee: 65_000n, areOutputsOpen: true, vsize: { least: 100, stated: 100 } }];
    const large = [{ ...open[0], vsize: { least: 100, stated: 50_000 } }];
    const boxes = [
      asked({ possible: open, fastestRate: present(10) }),
      asked({ possible: open, fastestRate: last(10), isReading: true }),
      asked({ possible: open }),
      asked({ possible: large }),
    ].map(highFeeOf);
    expect(boxes.map(box => box?.comparison)).toEqual(Array(4).fill('outputs-open'));
    expect(new Set(boxes.map(box => box?.token)).size).toBe(1);
    expect(
      highFeeCopy.warning('0.00065 BTC ($30.00)', { comparison: 'outputs-open', isNamed: false })
    ).toBe(
      'Up to 0.00065 BTC ($30.00) of your coins could go to the fee: this signature does not fix all outputs.'
    );
  });

  it('has a sentence for each case', () => {
    const amount = '0.01234567 BTC ($580.00)';
    function sentences(isNamed: boolean) {
      return ([1235, 'reading', 'no-rate', 'size-not-checked'] as const).map(comparison =>
        highFeeCopy.warning(amount, { comparison, isNamed })
      );
    }
    const sizeNotChecked =
      'The fee may be very high: 0.01234567 BTC ($580.00). The size of this transaction could not be checked.';
    expect(sentences(false)).toEqual([
      'The fee is very high: 0.01234567 BTC ($580.00), about 1,235 times what a fast confirmation costs right now.',
      'The fee is very high: 0.01234567 BTC ($580.00).',
      'The fee is very high: 0.01234567 BTC ($580.00). The current fee rate could not be read.',
      sizeNotChecked,
    ]);
    expect(sentences(true)).toEqual([
      'The fee the request names is very high: 0.01234567 BTC ($580.00), about 1,235 times what a fast confirmation costs right now.',
      'The fee the request names is very high: 0.01234567 BTC ($580.00).',
      'The fee the request names is very high: 0.01234567 BTC ($580.00). The current fee rate could not be read.',
      sizeNotChecked,
    ]);
  });
});
