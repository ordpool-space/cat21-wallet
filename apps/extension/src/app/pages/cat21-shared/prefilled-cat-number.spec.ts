import { describe, expect, it } from 'vitest';

import { prefilledCatNumberOf } from './prefilled-cat-number';

const NOW = { accountId: 'aabbccdd:0', networkId: 'mainnet' };

describe('prefilledCatNumberOf', () => {
  it.each([
    [{ prefilledCatNumber: 0 }, 0],
    [{ prefilledCatNumber: 1385, prefilledPaymentAddress: 'bc1q' }, 1385],
  ])('reads %j as %s', (state, expected) => {
    expect(prefilledCatNumberOf({ ...state, madeFor: { ...NOW } }, NOW)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    'state',
    { madeFor: NOW },
    { prefilledCatNumber: '1385', madeFor: NOW },
    { prefilledCatNumber: -1, madeFor: NOW },
    { prefilledCatNumber: 1.5, madeFor: NOW },
    { prefilledCatId: 'ab'.repeat(32), madeFor: NOW },
  ])('answers null for %j', state => {
    expect(prefilledCatNumberOf(state, NOW)).toBeNull();
  });

  it.each([
    ['another account', { ...NOW, accountId: 'aabbccdd:1' }],
    ['the same place on another key', { ...NOW, accountId: '11223344:0' }],
    ['another network', { ...NOW, networkId: 'testnet4' }],
    ['nobody', undefined],
  ])('answers null for a cat that was chosen for %s', (_label, madeFor) => {
    expect(prefilledCatNumberOf({ prefilledCatNumber: 1385, madeFor }, NOW)).toBeNull();
  });
});
