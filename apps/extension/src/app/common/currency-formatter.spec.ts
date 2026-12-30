import { createMoney } from '@leather.io/utils';

import { formatCurrency } from './currency-formatter';

function bitcoin(sats: number | bigint, options?: Parameters<typeof formatCurrency>[1]) {
  return formatCurrency(createMoney(sats, 'BTC'), options).replaceAll('\u00a0', ' ');
}

describe('formatCurrency: bitcoin', () => {
  it.each([
    [0, '0 sats'],
    [141, '141 sats'],
    [999_999, '999 999 sats'],
    [1_000_000, '0.01000000 BTC'],
    [5_100_000, '0.05100000 BTC'],
    [123_456_780_000_000, '1 234 567.80000000 BTC'],
    [-40_000, '-40 000 sats'],
  ])('%d sats: %s', (sats, text) => {
    expect(bitcoin(sats)).toBe(text);
  });

  it('keeps every digit above 2^53', () => {
    expect(bitcoin(2n ** 53n + 1n)).toBe('90 071 992.54740993 BTC');
  });

  it('keeps its unit and its digits whatever the options say', () => {
    expect(bitcoin(40_000, { showCurrency: false })).toBe('40 000 sats');
    expect(bitcoin(123_456_780_000_000, { preset: 'shorthand-balance' })).toBe(
      '1 234 567.80000000 BTC'
    );
  });
});

describe('formatCurrency: another currency', () => {
  it('is Leather’s formatter, with the options', () => {
    expect(formatCurrency(createMoney(123_456, 'USD'))).toBe('$1,234.56');
  });
});
