import { describe, expect, it } from 'vitest';

import { formFeeRowValue } from './utils';

/* HACK -- Cat21: the fee row of the send review shows the rate at most two
   decimals, rounded half up (SDK `roundFeeRate`). */
describe('formFeeRowValue', () => {
  it.each([
    [0.373, false, '0.37 sats/vB'],
    [2.795, false, '2.8 sats/vB'],
    [1.005, true, '(Custom) 1.01 sats/vB'],
  ])('shows %s (custom %s) as %s', (feeRate, isCustomFee, text) => {
    expect(formFeeRowValue(feeRate, isCustomFee)).toBe(text);
  });
});
