import BigNumber from 'bignumber.js';
import { describe, expect, it } from 'vitest';
import * as yup from 'yup';

import { btcInsufficientBalanceValidator, btcMinimumSpendValidator } from './amount-validators';
import {
  btcAmountPrecisionValidator,
  btcAmountTextValidator,
  currencyAmountValidator,
} from './currency-validators';

/* The BTC amount field of the send form: its text is the amount, or it is refused. */

const amount = btcAmountTextValidator(
  yup
    .number()
    .concat(btcMinimumSpendValidator())
    .concat(btcAmountPrecisionValidator('eight decimals'))
    .concat(currencyAmountValidator())
    .concat(
      btcInsufficientBalanceValidator({
        calcMaxSpend: () => ({ spendableBitcoin: new BigNumber(100) }),
        recipient: '',
        utxos: [],
      })
    ),
  'eight decimals'
);
function verdict(typed: string | undefined): unknown {
  try {
    return amount.validateSync(typed);
  } catch (error) {
    return error instanceof yup.ValidationError ? error.message : error;
  }
}

const notANumber = 'Enter the amount in BTC with a point, for example 0.5.';

describe('the BTC amount field', () => {
  it.each([
    ['0.5', 0.5],
    ['.5', 0.5],
    ['5.', 5],
    [' 1.25 ', 1.25],
    ['0.00000546', 0.00000546],
    ['99.12345678', 99.12345678],
  ])('%j is %d BTC', (typed, btc) => {
    expect(verdict(typed)).toBe(btc);
  });

  it.each(['0,5', '21 000', '0x10', '1e-3', '1e1', '-', 'abc'])('%j is no amount', typed => {
    expect(verdict(typed)).toBe(notANumber);
  });

  it.each([
    ['0.123456789', 'eight decimals'],
    ['0.500000001', 'eight decimals'],
    ['0.00000545', 'Minimum is 0.00000546 BTC'],
    ['0', 'Minimum is 0.00000546 BTC'],
    ['101', 'Insufficient funds'],
    [undefined, 'Minimum is 0.00000546 BTC'],
  ])('%j is refused: %s', (typed, reason) => {
    expect(verdict(typed)).toBe(reason);
  });
});
