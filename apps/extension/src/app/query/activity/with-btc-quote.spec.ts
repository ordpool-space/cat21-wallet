import { describe, expect, it } from 'vitest';

import { btcAsset, stxAsset } from '@leather.io/constants';
import { type SendAssetActivity, createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { withBtcQuote } from './with-btc-quote';

/* HACK -- Cat21: a BTC entry of the activity and its value in dollars. */

const amount = createMoney(100_000, 'BTC');
const sent: SendAssetActivity = {
  type: 'sendAsset',
  level: 'account',
  account: { fingerprint: 'f', accountIndex: 0 },
  timestamp: 1_795_800_000,
  txid: 'a'.repeat(64),
  status: 'success',
  asset: btcAsset,
  amount: amount.amount,
  receivers: [],
  value: { crypto: amount },
};
const price = createMarketData(createMarketPair('BTC', 'USD'), createMoney(100_000_00, 'USD'));

describe('withBtcQuote', () => {
  it('adds the dollars at the given price and keeps the BTC', () => {
    expect(withBtcQuote(sent, price)).toEqual({
      ...sent,
      value: { crypto: amount, quote: createMoney(100_00, 'USD') },
    });
  });

  it('leaves an entry as it is without a price', () => {
    expect(withBtcQuote(sent, null)).toBe(sent);
  });

  it('prices no other asset', () => {
    const other: SendAssetActivity = { ...sent, asset: stxAsset };
    expect(withBtcQuote(other, price)).toBe(other);
  });
});
