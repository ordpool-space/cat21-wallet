import { parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { catCardHeading, mergeAccountCats } from './cat21-list-cats';

const TAPROOT_CAT = parseCatId('98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892');
const PAYMENT_CAT = parseCatId('4a86f3d5d3b3b4bb6e7c1d2f5b5a0c9e8d7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b');

describe('mergeAccountCats', () => {
  it('lists the cats at the ordinals address as movable, those at the payment address as not', () => {
    expect(mergeAccountCats([TAPROOT_CAT], [PAYMENT_CAT])).toEqual([
      { catId: TAPROOT_CAT, movable: true },
      { catId: PAYMENT_CAT, movable: false },
    ]);
  });

  it('lists a cat listed at both addresses once, as the ordinals-address cat', () => {
    expect(mergeAccountCats([TAPROOT_CAT], [PAYMENT_CAT, TAPROOT_CAT])).toEqual([
      { catId: TAPROOT_CAT, movable: true },
      { catId: PAYMENT_CAT, movable: false },
    ]);
  });

  it('lists a cat repeated within one address once', () => {
    expect(mergeAccountCats([TAPROOT_CAT, TAPROOT_CAT], [])).toEqual([
      { catId: TAPROOT_CAT, movable: true },
    ]);
  });
});

describe('catCardHeading', () => {
  it('names a cat by its number, and only by the number cat21-ord reported', () => {
    expect(catCardHeading(0)).toBe('Cat\u00A0#0');
    expect(catCardHeading(1_234)).toBe('Cat\u00A0#1234');
    // Not loaded or not reachable: no number, never a guessed one.
    expect(catCardHeading(null)).toBe('Cat');
  });
});
