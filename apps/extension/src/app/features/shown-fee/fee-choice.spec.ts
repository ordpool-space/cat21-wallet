import { describe, expect, it } from 'vitest';

import { rateOfChoice } from './fee-choice';

const rates = { low: { rate: 1 }, standard: { rate: 2 }, high: { rate: 3 } };

describe('rateOfChoice', () => {
  it("is the network's present rate for an option", () => {
    expect(rateOfChoice({ option: 'low' }, rates)).toBe(1);
    expect(rateOfChoice({ option: 'standard' }, rates)).toBe(2);
    expect(rateOfChoice({ option: 'high' }, rates)).toBe(3);
  });

  it('is the typed rate up to 50 times the high rate, and none above', () => {
    expect(rateOfChoice({ typed: 150 }, rates)).toBe(150);
    expect(rateOfChoice({ typed: 150.1 }, rates)).toBeNull();
  });
});
