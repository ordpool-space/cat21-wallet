import {
  type CatUtxoContent,
  Network,
  assetConsentRequest,
  defaultCoinLink,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import {
  type CatUnitState,
  type ConsentOutlook,
  type TradeNames,
  catUnitHoldsApprove,
  catUnitReadsAgain,
  describeCatUnit,
  readCatUnit,
  readConfirmableCatUnit,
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
  spent: false,
  assets: [
    { kind: 'cat', catId: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
    { kind: 'cat', catId: BONUS_CAT_ID, number: 4021, satpoint: CAT_SATPOINT, sat: 1_000 },
  ],
  runeNames: [],
  runeBalances: null,
  rareSats: [],
  moreRareSats: false,
};

const inscriptionOnAnotherSat: CatUtxoContent = {
  indexed: true,
  spent: false,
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
  rareSats: [],
  moreRareSats: false,
};

function linkFor(kind: Parameters<typeof defaultCoinLink>[0], ref: string) {
  return defaultCoinLink(kind, ref);
}

describe('readCatUnit', () => {
  it('lets a cat and its bonus cat on one sat move, and names both', async () => {
    const state = await readCatUnit(portOf(catAndBonusCat), OUTPOINT, 'transfer');
    expect(state).toEqual({ status: 'movable', outpoint: OUTPOINT, assets: catAndBonusCat.assets });
    expect(describeCatUnit(state, linkFor, null)).toEqual({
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
    const state = await readCatUnit(portOf(inscriptionOnAnotherSat), OUTPOINT, 'transfer');
    expect(state.status).toBe('refused');
    if (state.status !== 'refused') return;
    expect(state.reason).toBe('additional-inscriptions');
    expect(state.message).toContain(`Inscription ${shortId(INSCRIPTION_ID)}`);
    expect(state.assets).toEqual(inscriptionOnAnotherSat.assets);
    expect(describeCatUnit(state, linkFor, null)).toEqual({
      kind: 'refused',
      title: 'This cat’s coin can’t move',
      message: state.message,
      items: [],
    });
    expect(catUnitHoldsApprove(state)).toBe(true);
  });

  it('refuses a coin whose read failed as unknown content, never as "only the cat"', async () => {
    const failing = { inspectCatUtxo: () => Promise.reject(new Error('ord 503')) };
    const state = await readCatUnit(failing, OUTPOINT, 'transfer');
    expect(state).toMatchObject({ status: 'refused', reason: 'content-unknown', assets: [] });
    expect(catUnitHoldsApprove(state)).toBe(true);
  });
});

describe('a cat’s coin that is already spent', () => {
  const spent: CatUtxoContent = { ...catAndBonusCat, spent: true };
  const names: TradeNames = { source: 'coin', chosenCatId: CAT_ID };

  it.each([
    ['transfer', undefined, 'This coin has already been spent, so it cannot be moved.'],
    [
      'accept',
      names,
      'The coin this bid asks for has already been spent, so the bid cannot be accepted.',
    ],
    [
      'ask',
      names,
      'This cat’s coin has already been spent, so it cannot be listed for sale. Load the cat again.',
    ],
    [
      'create-bid',
      names,
      'This cat’s coin has already been spent, so no bid can be made on it. Load the cat again.',
    ],
  ] as const)('%s is held, with the sentence for it', async (action, bid, message) => {
    const state = await readCatUnit(portOf(spent), OUTPOINT, action, bid);
    expect(state).toMatchObject({ status: 'refused', message: message.replace('’', "'") });
    expect(catUnitHoldsApprove(state)).toBe(true);
  });

  it('no confirmation lifts it', async () => {
    const state = await readConfirmableCatUnit(portOf(spent), OUTPOINT, { transferOf: CAT_ID });
    expect(state).toMatchObject({ status: 'refused' });
    expect(catUnitHoldsApprove(state)).toBe(true);
  });
});

it('a transfer reads its coin for the cat the request names', async () => {
  const bonusCatOnly = {
    ...catAndBonusCat,
    assets: catAndBonusCat.assets.filter(
      asset => asset.kind === 'cat' && asset.catId === BONUS_CAT_ID
    ),
  };
  const moved = await readConfirmableCatUnit(portOf(bonusCatOnly), OUTPOINT, {
    transferOf: BONUS_CAT_ID,
  });
  expect(moved).toMatchObject({ status: 'movable' });
  const state = await readConfirmableCatUnit(portOf(bonusCatOnly), OUTPOINT, {
    transferOf: CAT_ID,
  });
  expect(state).toMatchObject({ status: 'refused', reason: 'not-on-input' });
  expect(catUnitHoldsApprove(state)).toBe(true);
});

describe('a coin with more than anyone reads by name', () => {
  const others = Array.from({ length: 12 }, (_, position) =>
    normalizeInscriptionId(`${(position + 1).toString(16).padStart(64, '0')}i0`)
  );
  const state: CatUnitState = {
    status: 'movable',
    outpoint: OUTPOINT,
    assets: [
      { kind: 'cat', catId: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
      ...others.map((inscriptionId, position) => ({
        kind: 'inscription' as const,
        inscriptionId,
        number: position,
        satpoint: CAT_SATPOINT,
        sat: 1_000,
      })),
    ],
  };

  it('is told as the cat and one count, with the line of every asset behind it', () => {
    const view = describeCatUnit(state, linkFor, null);
    if (view?.kind !== 'moves') throw new Error('the coin moves');
    expect(view.items.map(({ label }) => label)).toEqual(['Cat #12', '12\u00A0inscriptions']);
    expect(view.items[1].lines?.map(line => line.parts?.id)).toEqual(others);
  });

  it('is told with one count for each kind, each with its own lines', () => {
    const cats = Array.from({ length: 11 }, (_, position) =>
      parseCatId((position + 1).toString(16).padStart(64, 'c'))
    );
    const inscriptions = state.assets.filter(({ kind }) => kind === 'inscription');
    const catAssets = cats.map((id, position) => ({
      kind: 'cat' as const,
      catId: id,
      number: 100 + position,
      satpoint: CAT_SATPOINT,
      sat: 1_000,
    }));
    const view = describeCatUnit(
      { ...state, assets: [...catAssets, ...inscriptions] },
      linkFor,
      null
    );
    if (view?.kind !== 'moves') throw new Error('the coin moves');
    expect(view.items.map(({ label }) => label)).toEqual(['11\u00A0cats', '12\u00A0inscriptions']);
    const [ofCats, ofInscriptions] = view.items.map(({ lines }) => lines ?? []);
    expect(ofCats.map(line => line.text)).toEqual(
      cats.map((_, position) => `Cat\u00A0#${100 + position}`)
    );
    expect(ofInscriptions.map(line => line.parts?.id)).toEqual(others);
  });
});

describe('a coin that could not be read, and the box below it', () => {
  const unread = { inspectCatUtxo: () => Promise.reject(new Error('ord 503')) };
  const request = assetConsentRequest({
    network: Network.Mainnet,
    action: 'transfer',
    role: 'cat-utxo',
    outpoint: OUTPOINT,
    reason: 'content-unknown',
    items: [],
    moreRareSats: null,
    unchecked: {
      destinations: [{ kind: 'recipient', vout: 0, script: '0014', address: null }],
      known: [],
    },
    reinscription: null,
  });

  it('points to the box only when there is one', async () => {
    const state = await readConfirmableCatUnit(unread, OUTPOINT, { transferOf: CAT_ID });
    expect(state.status).toBe('needs-consent');
    expect(describeCatUnit(state, linkFor, request)).toMatchObject({
      message: expect.stringContaining('confirm below'),
    });
    expect(describeCatUnit(state, linkFor, null)).toMatchObject({
      message: expect.not.stringContaining('confirm below'),
    });
  });

  const notAskedYet: ConsentOutlook = { status: 'unknown' };
  const boxShown: ConsentOutlook = { status: 'known', request, stays: [] };
  const nothingToAsk: ConsentOutlook = { status: 'known', request: null, stays: [] };
  const forTransfer = { transferOf: CAT_ID };
  const runeOnTheCoin: CatUtxoContent = { ...catAndBonusCat, runeNames: ['UNCOMMON•GOODS'] };

  it.each<{
    coin: string;
    read(): CatUnitState | Promise<CatUnitState>;
    is: { status: CatUnitState['status']; reason?: string };
    again: { notAskedYet: boolean; boxShown: boolean; nothingToAsk: boolean };
  }>([
    {
      coin: 'unread and refused',
      read: () => readCatUnit(unread, OUTPOINT, 'transfer'),
      is: { status: 'refused', reason: 'content-unknown' },
      again: { notAskedYet: true, boxShown: true, nothingToAsk: true },
    },
    {
      coin: 'unread, a person may confirm',
      read: () => readConfirmableCatUnit(unread, OUTPOINT, forTransfer),
      is: { status: 'needs-consent', reason: 'content-unknown' },
      again: { notAskedYet: true, boxShown: false, nothingToAsk: false },
    },
    {
      coin: 'read and refused for a rune',
      read: () => readCatUnit(portOf(runeOnTheCoin), OUTPOINT, 'transfer'),
      is: { status: 'refused', reason: 'runes' },
      again: { notAskedYet: false, boxShown: false, nothingToAsk: false },
    },
    {
      coin: 'read with a rune, a person may confirm',
      read: () => readConfirmableCatUnit(portOf(runeOnTheCoin), OUTPOINT, forTransfer),
      is: { status: 'needs-consent', reason: 'runes' },
      again: { notAskedYet: false, boxShown: false, nothingToAsk: false },
    },
    {
      coin: 'read and free to move',
      read: () => readCatUnit(portOf(catAndBonusCat), OUTPOINT, 'transfer'),
      is: { status: 'movable' },
      again: { notAskedYet: false, boxShown: false, nothingToAsk: false },
    },
    {
      coin: 'still being read',
      read: () => ({ status: 'loading' }),
      is: { status: 'loading' },
      again: { notAskedYet: false, boxShown: false, nothingToAsk: false },
    },
    {
      coin: 'not part of the action',
      read: () => ({ status: 'not-applicable' }),
      is: { status: 'not-applicable' },
      again: { notAskedYet: false, boxShown: false, nothingToAsk: false },
    },
  ])('is read again by itself or not: $coin', async ({ read, is, again }) => {
    const state = await read();
    expect(state).toMatchObject(is);
    expect({
      notAskedYet: catUnitReadsAgain(state, notAskedYet),
      boxShown: catUnitReadsAgain(state, boxShown),
      nothingToAsk: catUnitReadsAgain(state, nothingToAsk),
    }).toEqual(again);
  });
});

describe('describeCatUnit / catUnitHoldsApprove', () => {
  it('holds Approve and says "checking" while the coin is read', () => {
    const loading: CatUnitState = { status: 'loading' };
    expect(describeCatUnit(loading, linkFor, null)).toEqual({ kind: 'checking' });
    expect(catUnitHoldsApprove(loading)).toBe(true);
  });

  it('renders nothing and holds nothing for an action that moves no cat UTXO', () => {
    const none: CatUnitState = { status: 'not-applicable' };
    expect(describeCatUnit(none, linkFor, null)).toBeNull();
    expect(catUnitHoldsApprove(none)).toBe(false);
  });

  it('names a cat without a number by its sat, never by an id, and links nowhere', () => {
    const state: CatUnitState = {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [{ kind: 'cat', catId: CAT_ID, number: null, satpoint: CAT_SATPOINT, sat: 1_000 }],
    };
    expect(describeCatUnit(state, linkFor, null)).toMatchObject({
      items: [{ label: 'a cat on sat 1000', href: null }],
    });
  });

  it('names a cat without a number or sat as one whose number is not known', () => {
    const state: CatUnitState = {
      status: 'movable',
      outpoint: OUTPOINT,
      assets: [{ kind: 'cat', catId: CAT_ID, number: null, satpoint: CAT_SATPOINT, sat: null }],
    };
    expect(describeCatUnit(state, linkFor, null)).toMatchObject({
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
    expect(describeCatUnit(state, linkFor, null)).toMatchObject({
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
    spent: false,
    assets: [{ kind: 'cat', catId: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 }],
    runeNames: [],
    runeBalances: null,
    rareSats: [],
    moreRareSats: false,
  };
  const catAwayFromFirstSat: CatUtxoContent = {
    indexed: true,
    spent: false,
    assets: [
      { kind: 'cat', catId: CAT_ID, number: 12, satpoint: CAT_SATPOINT, sat: 1_000 },
      { kind: 'cat', catId: BONUS_CAT_ID, number: 4021, satpoint: OTHER_SATPOINT, sat: 1_330 },
    ],
    runeNames: [],
    runeBalances: null,
    rareSats: [],
    moreRareSats: false,
  };
  const ask: TradeNames = { source: 'coin', chosenCatId: CAT_ID };

  it('a coin with only the chosen cat moves, so Approve is not held', async () => {
    const state = await readCatUnit(portOf(onlyTheCat), OUTPOINT, 'ask', ask);
    expect(state).toEqual({ status: 'movable', outpoint: OUTPOINT, assets: onlyTheCat.assets });
    expect(catUnitHoldsApprove(state)).toBe(false);
  });

  it('the popup’s own ask of a coin with a bonus cat on the cat’s sat moves, naming both', async () => {
    const state = await readCatUnit(portOf(catAndBonusCat), OUTPOINT, 'ask', ask);
    expect(state).toEqual({ status: 'movable', outpoint: OUTPOINT, assets: catAndBonusCat.assets });
  });

  it('gate: a cat away from the coin’s first sat holds Approve', async () => {
    const state = await readCatUnit(portOf(catAwayFromFirstSat), OUTPOINT, 'ask', ask);
    expect(state).toMatchObject({ status: 'refused', rule: 'bid', reason: 'offset-not-zero' });
    expect(catUnitHoldsApprove(state)).toBe(true);
  });

  it('reason: the notice says which cat sits away from the first sat and names everything on the coin', async () => {
    const state = await readCatUnit(portOf(catAwayFromFirstSat), OUTPOINT, 'ask', ask);
    expect(describeCatUnit(state, linkFor, null)).toEqual({
      kind: 'refused',
      title: 'This coin can’t be traded',
      message:
        'Cat #4021\u00A0does not sit on the first sat of this coin. A coin like this cannot be traded for now.',
      items: [
        { label: 'Cat #12', href: linkFor('cat', '12') },
        { label: 'Cat #4021', href: linkFor('cat', '4021') },
      ],
    });
  });

  it('an agent’s request that leaves the bonus cat unnamed is refused before the click, naming it', async () => {
    const state = await readCatUnit(portOf(catAndBonusCat), OUTPOINT, 'accept', {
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
    const state = await readCatUnit(portOf(catAndBonusCat), OUTPOINT, 'accept', {
      source: 'request',
      names: { catIds: [CAT_ID, BONUS_CAT_ID], inscriptionIds: [] },
    });
    expect(state.status).toBe('movable');
  });

  it('names the gate refuses show its sentence before the click, with the coin’s items', async () => {
    const state = await readCatUnit(portOf(onlyTheCat), OUTPOINT, 'accept', {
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
    const state = await readCatUnit(portOf(catAwayFromFirstSat), OUTPOINT, 'transfer');
    expect(state).toMatchObject({ status: 'refused', rule: 'transfer', reason: 'multiple-cats' });
    expect(describeCatUnit(state, linkFor, null)).toMatchObject({
      title: 'This cat’s coin can’t move',
      items: [],
    });
  });
});
