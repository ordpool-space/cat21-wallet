import { type CatUtxoContent, defaultCoinLink } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import {
  type CatUnitState,
  catUnitHoldsApprove,
  describeCatUnit,
  readCatUnit,
} from './cat21-cat-unit.model';

/**
 * The cat unit through the SDK's real rule (`assertCatUtxoMovable`); only the
 * port, the IO boundary, is stubbed, with `CatUtxoContent` as
 * `inspectCatUtxoViaOrd` returns it (satpoints on the read output).
 */
const TXID = 'ab'.repeat(32);
const OUTPOINT = `${TXID}:0`;
const CAT_SATPOINT = `${OUTPOINT}:0`;
const OTHER_SATPOINT = `${OUTPOINT}:330`;
const CAT_ID = `${'c1'.repeat(32)}i0`;
// A transfer built with nLockTime=21 mints its bonus cat onto output 0,
// offset 0: the sat the moved cat already sits on.
const BONUS_CAT_ID = `${'b2'.repeat(32)}i0`;
const INSCRIPTION_ID = `${'d3'.repeat(32)}i0`;

function portOf(content: CatUtxoContent) {
  return { inspectCatUtxo: () => Promise.resolve(content) };
}

const catAndBonusCat: CatUtxoContent = {
  indexed: true,
  assets: [
    { kind: 'cat', id: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
    { kind: 'cat', id: BONUS_CAT_ID, number: 4021, satpoint: CAT_SATPOINT, sat: 1_000 },
  ],
  runeNames: [],
  runeBalances: null,
};

const inscriptionOnAnotherSat: CatUtxoContent = {
  indexed: true,
  assets: [
    { kind: 'cat', id: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
    { kind: 'inscription', id: INSCRIPTION_ID, number: 7, satpoint: OTHER_SATPOINT, sat: 1_330 },
  ],
  runeNames: [],
  runeBalances: null,
};

function linkFor(kind: Parameters<typeof defaultCoinLink>[0], ref: string) {
  return defaultCoinLink(kind, ref);
}

describe('readCatUnit', () => {
  it('lets a cat and its bonus cat on one sat move, and names both', async () => {
    const state = await readCatUnit(portOf(catAndBonusCat), OUTPOINT);
    expect(state).toEqual({ status: 'movable', outpoint: OUTPOINT, assets: catAndBonusCat.assets });
    expect(describeCatUnit(state, linkFor)).toEqual({
      kind: 'moves',
      heading: 'On the cat’s sat, moving together:',
      items: [
        { label: 'Cat #12', href: 'https://cat21.space/cat/12' },
        { label: 'Cat #4021', href: 'https://cat21.space/cat/4021' },
      ],
    });
    expect(catUnitHoldsApprove(state)).toBe(false);
  });

  it('refuses an inscription on another sat and names it in the sentence', async () => {
    const state = await readCatUnit(portOf(inscriptionOnAnotherSat), OUTPOINT);
    expect(state.status).toBe('refused');
    if (state.status !== 'refused') return;
    expect(state.reason).toBe('additional-inscriptions');
    expect(state.message).toContain(`inscription ${INSCRIPTION_ID}`);
    expect(state.assets).toEqual(inscriptionOnAnotherSat.assets);
    expect(describeCatUnit(state, linkFor)).toEqual({ kind: 'refused', message: state.message });
    expect(catUnitHoldsApprove(state)).toBe(true);
  });

  it('refuses a coin whose read failed as unknown content, never as "only the cat"', async () => {
    const failing = { inspectCatUtxo: () => Promise.reject(new Error('ord 503')) };
    const state = await readCatUnit(failing, OUTPOINT);
    expect(state).toMatchObject({ status: 'refused', reason: 'content-unknown', assets: [] });
    expect(catUnitHoldsApprove(state)).toBe(true);
  });
});

describe('describeCatUnit / catUnitHoldsApprove', () => {
  it('holds Approve and says "checking" while the coin is read', () => {
    const loading: CatUnitState = { status: 'loading' };
    expect(describeCatUnit(loading, linkFor)).toEqual({ kind: 'checking' });
    expect(catUnitHoldsApprove(loading)).toBe(true);
  });

  it('renders nothing and holds nothing for an action that moves no cat UTXO', () => {
    const none: CatUnitState = { status: 'not-applicable' };
    expect(describeCatUnit(none, linkFor)).toBeNull();
    expect(catUnitHoldsApprove(none)).toBe(false);
  });

  it('names a cat without a number by its id and links nowhere', () => {
    const state: CatUnitState = {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [{ kind: 'cat', id: CAT_ID, number: null, satpoint: CAT_SATPOINT, sat: null }],
    };
    expect(describeCatUnit(state, linkFor)).toMatchObject({
      items: [{ label: `cat ${CAT_ID}`, href: null }],
    });
  });

  it('links an ord inscription on the cat’s sat to its transaction', () => {
    const state: CatUnitState = {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [
        { kind: 'cat', id: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
        { kind: 'inscription', id: INSCRIPTION_ID, number: 7, satpoint: CAT_SATPOINT, sat: 1_000 },
      ],
    };
    expect(describeCatUnit(state, linkFor)).toMatchObject({
      items: [
        { label: 'Cat #12' },
        {
          label: `inscription ${INSCRIPTION_ID}`,
          href: `https://ordpool.space/tx/${'d3'.repeat(32)}?artifact=${INSCRIPTION_ID}`,
        },
      ],
    });
  });
});
