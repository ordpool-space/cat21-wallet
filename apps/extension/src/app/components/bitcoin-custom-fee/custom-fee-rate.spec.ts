import { describe, expect, it } from 'vitest';

import {
  customFeeRateError,
  customFeeRateSchema,
  feeRatesUnknown,
  usableFeeRate,
} from './custom-fee-rate';

describe('a typed fee rate', () => {
  const highRate = 3;

  it('may be up to 50 times the high rate', () => {
    expect(customFeeRateError('150', highRate)).toBeNull();
    expect(usableFeeRate('150', highRate)).toBe(150);
    expect(customFeeRateError('150.1', highRate)).toBe('Fee is too high');
    expect(usableFeeRate('150.1', highRate)).toBeNull();
  });

  it('is refused at any height while the high rate is not known', () => {
    expect(customFeeRateError('0.1', null)).toBe(feeRatesUnknown.typed);
    expect(usableFeeRate('0.1', null)).toBeNull();
    expect(() => customFeeRateSchema(null).validateSync('1')).toThrow(feeRatesUnknown.typed);
  });

  it('is at least the minimum relay fee', () => {
    expect(customFeeRateError('0.1', highRate)).toBeNull();
    expect(customFeeRateError('0.09', highRate)).toBe('Fee rate must be at least 0.1 sat/vB');
    expect(customFeeRateError('-1', highRate)).toBe('Fee rate must be at least 0.1 sat/vB');
  });

  it.each(['', ' ', 'x', '1,5', '1 000', 'Infinity x'])('is a number (%j)', rate => {
    expect(customFeeRateError(rate, highRate)).toBe('Fee is required');
    expect(usableFeeRate(rate, highRate)).toBeNull();
  });
});
