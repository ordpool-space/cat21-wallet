import { describe, expect, it } from 'vitest';

import { highFeeCopy, highFeeFrom, highFeeOf, isVeryHigh, timesFastest } from './high-fee';

describe('a very high fee', () => {
  it('has its two limits', () => {
    expect(highFeeFrom).toEqual({ timesFastestRate: 10, sats: 20_000n });
  });

  it.each([
    ['above ten times the fastest rate', 20_001n, 200, 10, true],
    ['at ten times the fastest rate', 20_000n, 200, 10, false],
    ['at the least amount', 20_000n, 100, 10, true],
    ['below the least amount', 19_999n, 100, 10, false],
    ['at a rate below one', 20_000n, 10_000, 0.1, true],
    ['at the highest rate to enter, without a present rate', 100_000n, 100, null, false],
    ['above the highest rate to enter, without a present rate', 100_001n, 100, null, true],
  ])('%s', (_, fee, vsize, fastestRate, expected) => {
    expect(isVeryHigh({ fee, vsize, fastestRate })).toBe(expected);
    expect(highFeeOf('00', { fee, vsize, fastestRate })?.fee).toBe(expected ? fee : undefined);
  });

  it('has a box for this request and this amount, whatever the present rate', () => {
    const paid = { fee: 50_000n, vsize: 100, fastestRate: 10 };
    const token = highFeeOf('00', paid)?.token;
    expect(token).toMatch(/^[\da-f]{64}$/u);
    expect(highFeeOf('00', { ...paid, vsize: 90, fastestRate: 20 })?.token).toBe(token);
    expect(highFeeOf('01', paid)?.token).not.toBe(token);
    expect(highFeeOf('00', { ...paid, fee: 50_001n })?.token).not.toBe(token);
  });

  it('says how many times a fast confirmation it costs, when that is known', () => {
    const paid = { fee: 1_234_567n, vsize: 200, fastestRate: 5 };
    expect(timesFastest(paid)).toBe(1235);
    expect(timesFastest({ ...paid, fastestRate: null })).toBeNull();
    expect(highFeeCopy.warning('0.01234567 BTC ($580.00)', 1235)).toBe(
      'The fee is very high: 0.01234567 BTC ($580.00), about 1,235 times what a fast confirmation costs right now.'
    );
    expect(highFeeCopy.warning('0.01234567 BTC', null)).toBe(
      'The fee is very high: 0.01234567 BTC.'
    );
  });
});
