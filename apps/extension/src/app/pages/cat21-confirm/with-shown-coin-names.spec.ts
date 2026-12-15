import type { CatUtxoAsset } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { withShownCoinNames } from './with-shown-coin-names';

const CAT_ID = `${'01'.repeat(32)}i0`;
const BONUS_CAT_ID = `${'02'.repeat(32)}i0`;
const OUTPOINT = `${'03'.repeat(32)}:0`;

function cat(id: string, number: number): CatUtxoAsset {
  return { kind: 'cat', id, number, satpoint: `${OUTPOINT}:0`, sat: null };
}

const LISTING = {
  catId: CAT_ID,
  priceSats: 50_000,
  paymentAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  expectedInscriptionIds: [CAT_ID],
};

describe('withShownCoinNames', () => {
  it('names the chosen cat and everything the dialog showed on its coin, in ord order', () => {
    const named = withShownCoinNames(LISTING, {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [cat(BONUS_CAT_ID, 4021), cat(CAT_ID, 7)],
    });
    // ord orders ids by the txid's internal byte order: '01…' reversed sorts first.
    expect(named.expectedInscriptionIds).toEqual([CAT_ID, BONUS_CAT_ID]);
    expect(named).toEqual({ ...LISTING, expectedInscriptionIds: [CAT_ID, BONUS_CAT_ID] });
  });

  it('names an id the cat and an ord inscription share once', () => {
    const reveal: CatUtxoAsset = { ...cat(CAT_ID, 7), kind: 'inscription' };
    const named = withShownCoinNames(LISTING, {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [cat(CAT_ID, 7), reveal],
    });
    expect(named.expectedInscriptionIds).toEqual([CAT_ID]);
  });

  it('keeps the chosen cat named when the coin the dialog read does not carry it', () => {
    const named = withShownCoinNames(LISTING, {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [cat(BONUS_CAT_ID, 4021)],
    });
    // The service then refuses the chosen cat as missing from the coin.
    expect(named.expectedInscriptionIds).toEqual([CAT_ID, BONUS_CAT_ID]);
  });

  it('keeps only the chosen cat while the dialog has not read the coin as movable', () => {
    expect(withShownCoinNames(LISTING, { status: 'loading' })).toBe(LISTING);
    expect(
      withShownCoinNames(LISTING, {
        status: 'refused',
        rule: 'offer',
        outpoint: OUTPOINT,
        reason: 'multiple-cats',
        message: 'This coin carries Cat #7 and, on another sat, Cat #4021.',
        assets: [cat(CAT_ID, 7), cat(BONUS_CAT_ID, 4021)],
      })
    ).toBe(LISTING);
  });
});
