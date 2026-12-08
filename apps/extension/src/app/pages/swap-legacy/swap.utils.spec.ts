import { describe, expect, it } from 'vitest';

import { createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { convertInputAmountValueToFiat, convertSwapAssetBalanceToFiat } from './swap.utils';

/* HACK -- Cat21: the bitcoin swap shows no fiat value when no price is known,
   neither a dash nor a crash on the missing price. */

const balance = createMoney(100_000, 'BTC');

describe('convertInputAmountValueToFiat', () => {
  it('has no fiat value without a price', () => {
    expect(convertInputAmountValueToFiat(balance, null, '0.001')).toBeUndefined();
  });

  it('values the amount at a known price', () => {
    const price = createMarketData(createMarketPair('BTC', 'USD'), createMoney(59273_00, 'USD'));
    // 0.001 BTC at 59 273 USD per BTC: 59.273 USD, in cents.
    expect(convertInputAmountValueToFiat(balance, price, '0.001')?.amount.toNumber()).toBe(5927.3);
  });
});

describe('convertSwapAssetBalanceToFiat', () => {
  it('shows nothing, not a dash, for an asset without a price', () => {
    expect(
      convertSwapAssetBalanceToFiat({
        balance,
        tokenId: 'token-btc',
        displayName: 'Bitcoin',
        fallback: 'BT',
        icon: '',
        name: 'BTC',
        marketData: null,
        principal: '',
      })
    ).toBe('');
  });
});
