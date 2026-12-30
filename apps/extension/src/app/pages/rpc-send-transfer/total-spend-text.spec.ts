import { describe, expect, it } from 'vitest';

import { createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { totalSpendText } from './total-spend-text';

/* HACK -- Cat21: a site's send request shows its total in bitcoin, with the value
   in dollars when a price is known, never an empty total. */

describe('totalSpendText', () => {
  const total = createMoney(10_500, 'BTC');

  it('shows the total in bitcoin without a price', () => {
    expect(totalSpendText(total, null)).toBe('10\u00a0500\u00a0sats');
  });

  it('shows the total in bitcoin with its value in dollars at a known price', () => {
    const price = createMarketData(createMarketPair('BTC', 'USD'), createMoney(59273_00, 'USD'));
    expect(totalSpendText(total, price)).toBe('10\u00a0500\u00a0sats ($6.22)');
  });
});
