import { describe, expect, it } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { availableOf, totalOf } from './account-balance-of';

/* HACK -- Cat21: an account's total and available balance from its BTC
   balance: in dollars, or in BTC while no price is known. */

function balanceOf(total: number, heldBack: number, symbol: 'BTC' | 'USD') {
  return createBtcBalance(
    createMoney(total, symbol),
    undefined,
    undefined,
    undefined,
    createMoney(heldBack, symbol)
  );
}

const btc = balanceOf(100_000, 20_000, 'BTC');
const quote = balanceOf(5_900, 1_180, 'USD');
const coin: OwnedUtxo = {
  txid: 'd'.repeat(64),
  vout: 0,
  value: 8_000,
  address: 'bc1qtest',
  path: "m/84'/0'/0'/0/0",
  keyOrigin: '00000000/84h/0h/0h/0/0',
};

describe('an account’s balances', () => {
  it('are in dollars with a price', () => {
    expect(totalOf({ btc, quote, unchecked: [] })).toEqual(createMoney(5_900, 'USD'));
    expect(availableOf({ btc, quote, unchecked: [] })).toEqual({
      state: 'known',
      value: createMoney(4_720, 'USD'),
    });
  });

  it('are in BTC without one', () => {
    expect(totalOf({ btc, quote: null, unchecked: [] })).toEqual(createMoney(100_000, 'BTC'));
    expect(availableOf({ btc, quote: null, unchecked: [] })).toEqual({
      state: 'known',
      value: createMoney(80_000, 'BTC'),
    });
  });

  it.each([
    ['with a price', quote],
    ['without one', null],
  ])('the available one is not known while coins are unchecked, %s', (_name, priced) => {
    const unchecked = ['did not answer', 'did not answer', 'HTTP 503'].map(cause => ({
      utxo: coin,
      cause,
    }));
    expect(availableOf({ btc, quote: priced, unchecked })).toEqual({
      state: 'unchecked',
      uncheckedCount: 3,
      causes: ['did not answer', 'HTTP 503'],
    });
  });
});
