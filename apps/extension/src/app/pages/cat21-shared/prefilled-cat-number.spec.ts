import { describe, expect, it } from 'vitest';

import { prefilledCatNumberOf } from './prefilled-cat-number';

describe('prefilledCatNumberOf', () => {
  it.each([
    [{ prefilledCatNumber: 0 }, 0],
    [{ prefilledCatNumber: 1385, prefilledPaymentAddress: 'bc1q' }, 1385],
  ])('reads %j as %s', (state, expected) => {
    expect(prefilledCatNumberOf(state)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    'state',
    {},
    { prefilledCatNumber: '1385' },
    { prefilledCatNumber: -1 },
    { prefilledCatNumber: 1.5 },
    { prefilledCatId: 'ab'.repeat(32) },
  ])('answers null for %j', state => {
    expect(prefilledCatNumberOf(state)).toBeNull();
  });
});
