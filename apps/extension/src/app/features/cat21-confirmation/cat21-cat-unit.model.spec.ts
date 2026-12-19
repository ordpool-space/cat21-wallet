import {
  type CatUtxoContent,
  defaultCoinLink,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import {
  type CatUnitState,
  type TradeNames,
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
const CAT_ID = parseCatId('c1'.repeat(32));
// A transfer built with nLockTime=21 mints its bonus cat onto output 0,
// offset 0: the sat the moved cat already sits on.
const BONUS_CAT_ID = parseCatId('b2'.repeat(32));
const INSCRIPTION_ID = normalizeInscriptionId(`${'d3'.repeat(32)}i0`);

/** An id in the short form the SDK's sentences name it by: its first and last eight characters. */
function shortId(id: string): string {
  return `${id.slice(0, 8)}…${id.slice(-8)}`;
}

function portOf(content: CatUtxoContent) {
  return { inspectCatUtxo: () => Promise.resolve(content) };
}

const catAndBonusCat: CatUtxoContent = {
  indexed: true,
  assets: [
    { kind: 'cat', catId: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
    { kind: 'cat', catId: BONUS_CAT_ID, number: 4021, satpoint: CAT_SATPOINT, sat: 1_000 },
  ],
  runeNames: [],
  runeBalances: null,
};

const inscriptionOnAnotherSat: CatUtxoContent = {
  indexed: true,
  assets: [
    { kind: 'cat', catId: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
    {
      kind: 'inscription',
      inscriptionId: INSCRIPTION_ID,
      number: 7,
      satpoint: OTHER_SATPOINT,
      sat: 1_330,
    },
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
    expect(state.message).toContain(`Inscription ${shortId(INSCRIPTION_ID)}`);
    expect(state.assets).toEqual(inscriptionOnAnotherSat.assets);
    expect(describeCatUnit(state, linkFor)).toEqual({
      kind: 'refused',
      title: 'This cat’s coin can’t move',
      message: state.message,
      items: [],
    });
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

  it('names a cat without a number by its sat, never by an id, and links nowhere', () => {
    const state: CatUnitState = {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [{ kind: 'cat', catId: CAT_ID, number: null, satpoint: CAT_SATPOINT, sat: 1_000 }],
    };
    expect(describeCatUnit(state, linkFor)).toMatchObject({
      items: [{ label: 'a cat on sat 1000', href: null }],
    });
  });

  it('names a cat without a number or sat as one whose number is not known', () => {
    const state: CatUnitState = {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [{ kind: 'cat', catId: CAT_ID, number: null, satpoint: CAT_SATPOINT, sat: null }],
    };
    expect(describeCatUnit(state, linkFor)).toMatchObject({
      items: [{ label: 'a cat whose number is not known', href: null }],
    });
  });

  it('links an ord inscription on the cat’s sat to its transaction', () => {
    const state: CatUnitState = {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [
        { kind: 'cat', catId: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
        {
          kind: 'inscription',
          inscriptionId: INSCRIPTION_ID,
          number: 7,
          satpoint: CAT_SATPOINT,
          sat: 1_000,
        },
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

describe('readCatUnit for a bid: ord’s bid rule before the click', () => {
  const onlyTheCat: CatUtxoContent = {
    indexed: true,
    assets: [{ kind: 'cat', catId: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 }],
    runeNames: [],
    runeBalances: null,
  };
  const catAwayFromFirstSat: CatUtxoContent = {
    indexed: true,
    assets: [
      { kind: 'cat', catId: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
      { kind: 'cat', catId: BONUS_CAT_ID, number: 4021, satpoint: OTHER_SATPOINT, sat: 1_330 },
    ],
    runeNames: [],
    runeBalances: null,
  };
  const ask: TradeNames = { source: 'coin', chosenCatId: CAT_ID };

  it('a coin with only the chosen cat moves, so Approve is not held', async () => {
    const state = await readCatUnit(portOf(onlyTheCat), OUTPOINT, ask);
    expect(state).toEqual({ status: 'movable', outpoint: OUTPOINT, assets: onlyTheCat.assets });
    expect(catUnitHoldsApprove(state)).toBe(false);
  });

  it('the popup’s own ask of a coin with a bonus cat on the cat’s sat moves, naming both', async () => {
    const state = await readCatUnit(portOf(catAndBonusCat), OUTPOINT, ask);
    expect(state).toEqual({ status: 'movable', outpoint: OUTPOINT, assets: catAndBonusCat.assets });
  });

  it('gate: a cat away from the coin’s first sat holds Approve', async () => {
    const state = await readCatUnit(portOf(catAwayFromFirstSat), OUTPOINT, ask);
    expect(state).toMatchObject({ status: 'refused', rule: 'bid', reason: 'offset-not-zero' });
    expect(catUnitHoldsApprove(state)).toBe(true);
  });

  it('reason: the notice says which cat sits away from the first sat and names everything on the coin', async () => {
    const state = await readCatUnit(portOf(catAwayFromFirstSat), OUTPOINT, ask);
    expect(describeCatUnit(state, linkFor)).toEqual({
      kind: 'refused',
      title: 'This coin can’t be traded',
      message:
        'Cat #4021 does not sit on the first sat of this coin. A coin like this cannot be traded for now.',
      items: [
        { label: 'Cat #12', href: linkFor('cat', '12') },
        { label: 'Cat #4021', href: linkFor('cat', '4021') },
      ],
    });
  });

  it('an agent’s request that leaves the bonus cat unnamed is refused before the click, naming it', async () => {
    const state = await readCatUnit(portOf(catAndBonusCat), OUTPOINT, {
      source: 'request',
      names: { catIds: [CAT_ID], inscriptionIds: [] },
    });
    expect(state).toMatchObject({
      status: 'refused',
      reason: 'not-named',
      message: 'This coin also carries Cat #4021, which is not named. Moving it would move it too.',
    });
  });

  it('an agent’s request naming both cats on one sat moves', async () => {
    const state = await readCatUnit(portOf(catAndBonusCat), OUTPOINT, {
      source: 'request',
      names: { catIds: [CAT_ID, BONUS_CAT_ID], inscriptionIds: [] },
    });
    expect(state.status).toBe('movable');
  });

  it('names the gate refuses show its sentence before the click, with the coin’s items', async () => {
    const state = await readCatUnit(portOf(onlyTheCat), OUTPOINT, {
      source: 'invalid',
      message: 'This request is not well formed, so it was not carried out. Start it again.',
    });
    expect(state).toEqual({
      status: 'refused',
      rule: 'bid',
      outpoint: OUTPOINT,
      reason: 'names-invalid',
      message: 'This request is not well formed, so it was not carried out. Start it again.',
      assets: onlyTheCat.assets,
    });
  });

  it('a transfer of the same coin keeps the transfer rule and its notice lists no items', async () => {
    const state = await readCatUnit(portOf(catAwayFromFirstSat), OUTPOINT);
    expect(state).toMatchObject({ status: 'refused', rule: 'transfer', reason: 'multiple-cats' });
    expect(describeCatUnit(state, linkFor)).toMatchObject({
      title: 'This cat’s coin can’t move',
      items: [],
    });
  });
});
