import {
  type CatId,
  type CatUtxoAsset,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { withShownCoinNames } from './with-shown-coin-names';

const CAT_ID = parseCatId('01'.repeat(32));
const BONUS_CAT_ID = parseCatId('02'.repeat(32));
/** The ord inscription a lockTime-21 reveal of CAT_ID also is. */
const REVEAL_INSCRIPTION_ID = normalizeInscriptionId(`${CAT_ID}i0`);
const OUTPOINT = `${'03'.repeat(32)}:0`;

function cat(catId: CatId, number: number): CatUtxoAsset {
  return { kind: 'cat', catId, number, satpoint: `${OUTPOINT}:0`, sat: null };
}

const ASK = {
  catId: CAT_ID,
  priceSats: 50_000,
  paymentAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  expectedCatIds: [CAT_ID],
  expectedInscriptionIds: [],
};

describe('withShownCoinNames', () => {
  it('names the chosen cat and everything the dialog showed on its coin, in ord order', () => {
    const named = withShownCoinNames(ASK, {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [cat(BONUS_CAT_ID, 4021), cat(CAT_ID, 7)],
    });
    // Cat ids are named ascending: '01…' before '02…'.
    expect(named.expectedCatIds).toEqual([CAT_ID, BONUS_CAT_ID]);
    expect(named).toEqual({ ...ASK, expectedCatIds: [CAT_ID, BONUS_CAT_ID] });
  });

  it('names a lockTime-21 reveal in both lists, each once', () => {
    // The reveal is a cat (by its mint txid) and an ord inscription (`<txid>i0`).
    const reveal: CatUtxoAsset = {
      kind: 'inscription',
      inscriptionId: REVEAL_INSCRIPTION_ID,
      number: 9,
      satpoint: `${OUTPOINT}:0`,
      sat: null,
    };
    const named = withShownCoinNames(
      { ...ASK, expectedInscriptionIds: [REVEAL_INSCRIPTION_ID] },
      { status: 'movable', outpoint: OUTPOINT, assets: [cat(CAT_ID, 7), reveal] }
    );
    expect(named.expectedCatIds).toEqual([CAT_ID]);
    expect(named.expectedInscriptionIds).toEqual([REVEAL_INSCRIPTION_ID]);
  });

  it('keeps the chosen cat named when the coin the dialog read does not carry it', () => {
    const named = withShownCoinNames(ASK, {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [cat(BONUS_CAT_ID, 4021)],
    });
    // The service then refuses the chosen cat as missing from the coin.
    expect(named.expectedCatIds).toEqual([CAT_ID, BONUS_CAT_ID]);
    expect(named.expectedInscriptionIds).toEqual([]);
  });

  it('keeps only the chosen cat while the dialog has not read the coin as movable', () => {
    expect(withShownCoinNames(ASK, { status: 'loading' })).toBe(ASK);
    expect(
      withShownCoinNames(ASK, {
        status: 'refused',
        rule: 'bid',
        outpoint: OUTPOINT,
        reason: 'multiple-cats',
        message: 'This coin carries Cat #7 and, on another sat, Cat #4021.',
        assets: [cat(CAT_ID, 7), cat(BONUS_CAT_ID, 4021)],
      })
    ).toBe(ASK);
  });
});
