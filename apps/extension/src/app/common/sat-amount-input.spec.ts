import { describe, expect, it } from 'vitest';

import { SAT_AMOUNT_INPUT_ERROR, parseSatAmountInput } from './sat-amount-input';

describe('parseSatAmountInput', () => {
  it.each([
    ['21000', 21_000],
    ['21 000', 21_000],
    ['21\u00a0000', 21_000],
    [' 21 000 ', 21_000],
    ['021', 21],
    ['0', 0],
    ['2100000000000000', 2_100_000_000_000_000],
  ])('%j is %d sats', (raw, sats) => {
    expect(parseSatAmountInput(raw)).toEqual({ kind: 'amount', sats });
  });

  it.each([[''], [' '], ['\u00a0 ']])('%j is empty, neither an amount nor a mistake', raw => {
    expect(parseSatAmountInput(raw)).toEqual({ kind: 'empty' });
  });

  it.each([
    ['a comma', '21,000'],
    ['a point', '21.000'],
    ['a minus', '-21000'],
    ['a plus', '+21000'],
    ['an exponent', '1e6'],
    ['hexadecimal', '0x10'],
    ['the unit', '21 000 sats'],
    ['letters', 'abc'],
    ['Infinity', 'Infinity'],
    ['digits of another script', '\u0662\u0661'],
    ['an invisible character', '21\u200b000'],
    ['a line break at the end', '21000\n'],
    ['one sat more than there can be', '2100000000000001'],
    ['more digits than a number holds', '9'.repeat(400)],
  ])('%s is refused: %j', (_name, raw) => {
    expect(parseSatAmountInput(raw)).toEqual({
      kind: 'invalid',
      message: 'Enter whole sats without a comma or a point, for example 21\u00a0000.',
    });
  });

  it('exports the sentence it answers with', () => {
    expect(parseSatAmountInput('x')).toEqual({ kind: 'invalid', message: SAT_AMOUNT_INPUT_ERROR });
  });
});
