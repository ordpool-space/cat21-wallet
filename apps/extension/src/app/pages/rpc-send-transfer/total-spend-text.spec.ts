import { describe, expect, it } from 'vitest';

import { createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { totalSpendText } from './total-spend-text';

/* HACK -- Cat21: a site's send request shows its total in BTC when no price
   is known, never an empty total. */

describe('totalSpendText', () => {
  const total = createMoney(10_500, 'BTC');

  it('shows the total in BTC without a price', () => {
    expect(totalSpendText(total, null)).toBe('0.000105\u00a0BTC');
  });

  it('shows the total in fiat at a known price', () => {
    const price = createMarketData(createMarketPair('BTC', 'USD'), createMoney(59273_00, 'USD'));
    expect(totalSpendText(total, price)).toBe('$6.22');
  });
});
