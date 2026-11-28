import { describe, expect, it } from 'vitest';

import { mergeAccountCats } from './cat21-list-cats';

const TAPROOT_CAT = '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892i0';
const PAYMENT_CAT = '4a86f3d5d3b3b4bb6e7c1d2f5b5a0c9e8d7f6a5b4c3d2e1f0a9b8c7d6e5f4a3bi0';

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
