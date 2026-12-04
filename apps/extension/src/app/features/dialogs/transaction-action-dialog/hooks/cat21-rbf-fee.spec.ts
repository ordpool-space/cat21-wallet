import { describe, expect, it } from 'vitest';

import {
  minimumReplacementFeeRate,
  replacementFeeRateError,
  replacementFeeSats,
  replacementVsize,
} from './cat21-rbf-fee';

/**
 * The increase-fee dialog's fee rules (cat21-rbf-fee.ts): the size the fee is
 * computed for, the fee in sats, and the form's verdict on a fee rate, each
 * through the SDK's helpers that follow Bitcoin Core v30.2 (minimum relay fee
 * 0.1 sat/vB, incremental relay fee 0.1 sat/vB).
 */

/** A replacement of a 200 vB transaction that paid 1000 sats, with a large change output. */
function check(
  feeRate: number,
  overrides: Partial<Parameters<typeof replacementFeeRateError>[0]> = {}
) {
  return replacementFeeRateError({
    feeRate,
    originalFeeSats: 1000,
    originalVsize: 200,
    replacementVsize: 200,
    highestRecommendedRate: null,
    maxFeeMultiplier: 50,
    change: { valueSats: 1_000_000, dustFloorSats: 300 },
    ...overrides,
  });
}

describe('replacementVsize', () => {
  it('is the original transaction’s vsize plus half a vbyte per input for longer signatures', () => {
    // weight 801 is 200.25 vB, rounded up to 201; two inputs add 1.
    expect(replacementVsize(801, 2)).toBe(202);
    // 200 vB and three inputs: 1.5 rounded up to 2.
    expect(replacementVsize(800, 3)).toBe(202);
  });
});

describe('replacementFeeSats', () => {
  it('rounds a fractional fee up, so the paid rate is never below the chosen one', () => {
    // 141 vB at 1.1 sat/vB is 155.1 sats.
    expect(replacementFeeSats(141, 1.1)).toBe(156);
  });

  it('takes a whole product as it is, not one sat more for floating-point noise', () => {
    // 100 vB at 1.1 sat/vB is 110.00000000000001 in IEEE 754.
    expect(replacementFeeSats(100, 1.1)).toBe(110);
  });
});

describe('replacementFeeRateError', () => {
  it('accepts a fractional rate that pays Core’s replacement minimum', () => {
    // 2.5 sat/vB over 200 vB is 500 sats; the original paid 400 (2 sat/vB).
    expect(check(2.5, { originalFeeSats: 400 })).toBeNull();
  });

  it('accepts the minimum relay rate of 0.1 sat/vB and rejects anything below', () => {
    // An original that paid nothing: 0.1 sat/vB over 200 vB is the 20-sat increment.
    expect(check(0.1, { originalFeeSats: 0 })).toBeNull();
    expect(check(0.09, { originalFeeSats: 0 })).toBe('Fee rate must be at least 0.1 sat/vB');
  });

  it('rejects an increase below the incremental relay fee and names the minimum', () => {
    // 5.01 sat/vB is 1002 sats: above the original's 1000, but Core requires
    // 1000 + 0.1 sat/vB × 200 vB = 1020.
    expect(check(5.01)).toBe(
      'This fee is too low to replace the transaction. It needs at least 1020 sats.'
    );
  });

  it('accepts exactly that minimum', () => {
    // 5.1 sat/vB over 200 vB is 1020 sats.
    expect(check(5.1)).toBeNull();
  });

  it('rejects a rate whose fee in sats exceeds the recommended limit', () => {
    // 10 sat/vB highest × 50 over 200 vB caps the fee at 100,000 sats; 600 sat/vB
    // is 120,000. Compared as a rate (600) against that sat amount, it passed.
    expect(check(600, { highestRecommendedRate: 10 })).toBe('Fee is too high');
    expect(check(500, { highestRecommendedRate: 10 })).toBeNull();
  });

  it('rejects a fee whose increase would leave the change output below its dust floor', () => {
    // 30 sat/vB over 200 vB is 6000 sats, an increase of 5000 over the
    // original's 1000: a 5000-sat change would be left with 0, under its 300
    // floor. 25 sat/vB takes 4000 and leaves 1000.
    const change = { valueSats: 5000, dustFloorSats: 300 };
    expect(check(30, { change })).toBe(
      'Fee is too high: the change in this transaction cannot pay it.'
    );
    expect(check(25, { change })).toBeNull();
  });

  it('refuses a transaction without a single change output to take the fee from', () => {
    expect(check(10, { change: null })).toBe(
      'This transaction has no single change output to pay a higher fee from.'
    );
  });
});

describe('minimumReplacementFeeRate', () => {
  it('is the lowest rate, in 0.001 sat/vB steps, whose fee meets Core’s replacement minimum', () => {
    // Original 1000 sats over 200 vB, replacement 202 vB: Core requires
    // 1000 + 0.1 sat/vB × 202 vB rounded up = 1021 sats. 5.050 × 202 is 1020.1,
    // rounded up to 1021; 5.049 × 202 is 1019.9, rounded up to 1020.
    const args = { originalFeeSats: 1000, originalVsize: 200, replacementVsize: 202 };
    const rate = minimumReplacementFeeRate(args);
    expect(rate).toBe(5.05);
    expect(check(rate, { replacementVsize: 202 })).toBeNull();
    expect(check(5.049, { replacementVsize: 202 })).toBe(
      'This fee is too low to replace the transaction. It needs at least 1021 sats.'
    );
  });
});
