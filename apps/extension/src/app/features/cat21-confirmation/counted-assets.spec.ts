import { describe, expect, it } from 'vitest';

import { assetDetails } from '@app/features/plain-send-coins/plain-send-coins.fixtures';

import { runeNamesShown } from './counted-assets';

describe('the runes whose links are looked up', () => {
  function withRunes(count: number) {
    const runeNames = Array.from({ length: count }, (_, position) => `RUNE•${position}`);
    return { ...assetDetails.inscription, runeNames };
  }

  it('are the ones a card names', () => {
    const assets = withRunes(10);
    expect(runeNamesShown(assets)).toEqual(assets.runeNames);
  });

  it('are none behind a count, and none on a coin without a detail', () => {
    expect(runeNamesShown(withRunes(11))).toEqual([]);
    expect(runeNamesShown(undefined)).toEqual([]);
  });
});
