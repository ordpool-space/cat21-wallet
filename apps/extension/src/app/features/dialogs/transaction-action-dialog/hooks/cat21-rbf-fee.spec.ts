import { describe, expect, it } from 'vitest';

import {
  minimumReplacementFeeRate,
  quoteReplacementFee,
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
    descendantFeeSats: 0,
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
      'This fee is too low to replace the transaction. It needs at least 1\u00a0020\u00a0sats.'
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

  it('says when the replacement minimum is above the fee limit, for any rate', () => {
    // 1 sat/vB highest × 2 over 200 vB caps the fee at 400 sats, below the
    // 1020 sats Core requires to replace a 1000-sat original. No rate passes
    // both, so the form says why instead of "too low" or "too high".
    const highLimit = { highestRecommendedRate: 1, maxFeeMultiplier: 2 };
    const sentence =
      'This transaction cannot be replaced within the fee limit: replacing it needs at least 1\u00a0020\u00a0sats, and the limit is 400\u00a0sats (2 times the highest recommended fee rate).';
    expect(check(3, highLimit)).toBe(sentence);
    expect(check(5.1, highLimit)).toBe(sentence);
    expect(check(10, highLimit)).toBe(sentence);
  });

  it('accepts the minimum when the limit equals it exactly', () => {
    // 5.1 sat/vB highest × 1 over 200 vB is a 1020-sat limit, Core's minimum.
    expect(check(5.1, { highestRecommendedRate: 5.1, maxFeeMultiplier: 1 })).toBeNull();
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

describe('a change that cannot pay for any replacement', () => {
  const sentence =
    'Insufficient funds. The change of this transaction does not cover a higher fee.';

  it('says so at every rate, and names no rate that would do', () => {
    // Core's minimum here is 1020 sats, 20 over the original's 1000.
    const change = { valueSats: 319, dustFloorSats: 300 };
    expect(check(5.1, { change })).toBe(sentence);
    expect(check(30, { change })).toBe(sentence);
  });

  it('a change that pays exactly the minimum and keeps its dust floor is enough', () => {
    expect(check(5.1, { change: { valueSats: 320, dustFloorSats: 300 } })).toBeNull();
  });
});

describe('quoteReplacementFee: what the dialog shows and the signature pays', () => {
  const args = {
    originalFeeSats: 1000,
    descendantFeeSats: 0,
    originalVsize: 200,
    replacementVsize: 201,
    highestRecommendedRate: null,
    maxFeeMultiplier: 50,
    change: { valueSats: 50_000, dustFloorSats: 300 },
  };

  it.each([
    ['10', 2010],
    ['10.001', 2011],
    ['7.5', 1508],
    ['.75e1', null],
  ])('%s sat/vB pays %s sats', (rate, feeSats) => {
    expect(quoteReplacementFee(rate, args).feeSats).toBe(feeSats);
  });

  it.each([
    ['', 'Fee is required'],
    ['0x10', 'Enter the fee rate with a point, for example 2.5.'],
    ['7,5', 'Enter the fee rate with a point, for example 2.5.'],
    ['0.05', 'Fee rate must be at least 0.1 sat/vB'],
    [
      '5',
      'This fee is too low to replace the transaction. It needs at least 1\u00a0021\u00a0sats.',
    ],
  ])('%j has no fee, only the reason', (rate, error) => {
    expect(quoteReplacementFee(rate, args)).toEqual({ feeSats: null, error });
  });
});

describe('minimumReplacementFeeRate', () => {
  it('is the lowest rate, in 0.001 sat/vB steps, whose fee meets Core’s replacement minimum', () => {
    // Original 1000 sats over 200 vB, replacement 202 vB: Core requires
    // 1000 + 0.1 sat/vB × 202 vB rounded up = 1021 sats. 5.050 × 202 is 1020.1,
    // rounded up to 1021; 5.049 × 202 is 1019.9, rounded up to 1020.
    const args = {
      originalFeeSats: 1000,
      descendantFeeSats: 0,
      originalVsize: 200,
      replacementVsize: 202,
    };
    const rate = minimumReplacementFeeRate(args);
    expect(rate).toBe(5.05);
    expect(check(rate, { replacementVsize: 202 })).toBeNull();
    expect(check(5.049, { replacementVsize: 202 })).toBe(
      'This fee is too low to replace the transaction. It needs at least 1\u00a0021\u00a0sats.'
    );
  });
});

/**
 * With unconfirmed descendants Core evicts them along with the original, so
 * the replacement pays their fees too (BIP125 rules 3 and 4,
 * cat21-rbf-descendants.ts). The change output pays only the increase over
 * the original's OWN fee, because the descendants' fees are paid by their own
 * inputs, not by this transaction's change.
 *
 * Core's rate rule compares against the direct conflict alone, its own fee
 * and vsize (`rbf.cpp:148`), so the descendants raise only rules 3 and 4.
 */
describe('a replacement of a transaction with unconfirmed descendants', () => {
  // Original 1000 sats over 200 vB, replacement 202 vB, descendants paying 3500.
  // Rules 3 and 4: 1000 + 3500 + 0.1 sat/vB × 202 vB rounded up = 4521 sats.
  // The rate rule over the original alone: F × 200 > 1000 × 202, F >= 1011.
  const withDescendants = { descendantFeeSats: 3500, replacementVsize: 202 };

  it('starts the form at the lowest rate that also pays the descendants’ fees', () => {
    const rate = minimumReplacementFeeRate({
      originalFeeSats: 1000,
      descendantFeeSats: 3500,
      originalVsize: 200,
      replacementVsize: 202,
    });
    // 22.377 × 202 is 4520.154, rounded up to 4521; 22.376 × 202 rounds to 4520.
    expect(rate).toBe(22.377);
    expect(check(rate, withDescendants)).toBeNull();
  });

  it('refuses a rate that would have replaced the original alone, naming the minimum', () => {
    expect(check(5.05, withDescendants)).toBe(
      'This fee is too low to replace the transaction. It needs at least 4\u00a0521\u00a0sats.'
    );
    expect(check(22.376, withDescendants)).toBe(
      'This fee is too low to replace the transaction. It needs at least 4\u00a0521\u00a0sats.'
    );
  });

  it('takes the fee increase over the original’s own fee from the change', () => {
    // 4521 sats replace a 1000-sat original: the change gives 3521, so 3800 sats
    // of change leave 279, below its 300-sat dust floor, and 3821 leave 300.
    expect(
      check(22.377, { ...withDescendants, change: { valueSats: 3800, dustFloorSats: 300 } })
    ).toBe('Insufficient funds. The change of this transaction does not cover a higher fee.');
    expect(
      check(22.377, { ...withDescendants, change: { valueSats: 3821, dustFloorSats: 300 } })
    ).toBeNull();
  });
});
