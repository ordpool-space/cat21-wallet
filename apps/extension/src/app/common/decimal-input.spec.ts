import { describe, expect, it } from 'vitest';

import { parseDecimalInput } from './decimal-input';

describe('parseDecimalInput', () => {
  it.each([
    ['0.5', 0.5],
    ['.5', 0.5],
    ['5.', 5],
    ['21', 21],
    ['0', 0],
    [' 1.25 ', 1.25],
    ['0.00000001', 0.00000001],
  ])('%j is the number %d', (raw, value) => {
    expect(Number(parseDecimalInput(raw))).toBe(value);
  });

  it.each([
    '',
    ' ',
    '.',
    ',',
    '0,5',
    '21 000',
    '21\u00a0000',
    '1.2.3',
    '-1',
    '+1',
    '1e-3',
    '1e6',
    '0x10',
    'Infinity',
    'NaN',
    'abc',
    '5 BTC',
    '\u0665',
  ])('%j is refused', raw => {
    expect(parseDecimalInput(raw)).toBeNull();
  });
});
