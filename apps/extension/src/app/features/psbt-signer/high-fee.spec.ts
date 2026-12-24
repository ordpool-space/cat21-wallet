import { describe, expect, it } from 'vitest';

import { compareWithFastest, highFeeCopy, highFeeFrom, highFeeOf, isVeryHigh } from './high-fee';

function present(satsPerVbyte: number) {
  return { satsPerVbyte, isPresent: true };
}
function last(satsPerVbyte: number) {
  return { satsPerVbyte, isPresent: false };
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
    expect(isVeryHigh({ fee, vsize, fastestRate })).toBe(expected);
    expect(highFeeOf('00', { fee, vsize, fastestRate })?.fee).toBe(expected ? fee : undefined);
  });

  it('has a box for this request and this amount, whatever the present rate', () => {
    const paid = { fee: 50_000n, vsize: 100, fastestRate: present(10) };
    const token = highFeeOf('00', paid)?.token;
    expect(token).toMatch(/^[\da-f]{64}$/u);
    expect(highFeeOf('00', { ...paid, vsize: 90, fastestRate: last(20) })?.token).toBe(token);
    expect(highFeeOf('01', paid)?.token).not.toBe(token);
    expect(highFeeOf('00', { ...paid, fee: 50_001n })?.token).not.toBe(token);
  });

  it('says how many times a fast confirmation it costs, when that is known', () => {
    const paid = { fee: 1_234_567n, vsize: 200, fastestRate: present(5) };
    expect(compareWithFastest(paid, false)).toBe(1235);
    for (const fastestRate of [null, last(5)]) {
      expect(compareWithFastest({ ...paid, fastestRate }, true)).toBe('reading');
      expect(compareWithFastest({ ...paid, fastestRate }, false)).toBe('no-rate');
    }
  });

  it('has a sentence for each case', () => {
    const amount = '0.01234567 BTC ($580.00)';
    expect(highFeeCopy.warning(amount, false, 1235)).toBe(
      'The fee is very high: 0.01234567 BTC ($580.00), about 1,235 times what a fast confirmation costs right now.'
    );
    expect(highFeeCopy.warning(amount, false, 'reading')).toBe(
      'The fee is very high: 0.01234567 BTC ($580.00).'
    );
    expect(highFeeCopy.warning(amount, false, 'no-rate')).toBe(
      'The fee is very high: 0.01234567 BTC ($580.00). The current fee rate could not be read.'
    );
    expect(highFeeCopy.warning(amount, true, 60)).toBe(
      'The fee the request names is very high: 0.01234567 BTC ($580.00), about 60 times what a fast confirmation costs right now.'
    );
    expect(highFeeCopy.warning(amount, true, 'no-rate')).toBe(
      'The fee the request names is very high: 0.01234567 BTC ($580.00). The current fee rate could not be read.'
    );
  });
});
