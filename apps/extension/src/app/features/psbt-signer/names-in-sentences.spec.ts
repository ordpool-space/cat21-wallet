import { SigHash } from '@scure/btc-signer';
import { type OutputAnswers, mainnetIndexes, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { type UtxoAssetDetail, parseCatId, shortenIdentifier } from 'ordpool-sdk/core';

import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import {
  assetDetails,
  ordAnswers,
  unnamedAssetDetail,
} from '@app/features/plain-send-coins/plain-send-coins.fixtures';

import { type TextPart, assetsText, infoText } from './asset-texts';
import { assetsOnTheWay } from './assets-on-the-way';
import { signatureScopeOf } from './signature-scope';
import { assetsCarried } from './what-can-change';

vi.mock('@leather.io/services', () => ({}));

/* What a person must not miss in the sentences about a coin: content nobody could name, more
   rare sats than the scan lists, and cats never stand behind "1 more". One row per sentence,
   from what the scan says about the coin to the words of the window. */

const home = { script: '0014aa', address: 'bc1qhome000000000000000000000000000home' };
const otherAccount = { script: '0014bb', address: 'bc1qother00000000000000000000000000other' };
const foreign = { script: '0014cc', address: 'bc1qalien00000000000000000000000000alien' };
const data = { script: '6a0461626364', address: null };
const { ALL, ALL_ANYONECANPAY, SINGLE, SINGLE_ANYONECANPAY } = SigHash;

const ids = ['1', '2', '3', '4', '5'].map(digit => `${digit.repeat(64)}i0`);
const [a, b, c] = ids.map(id => `Inscription ${shortenIdentifier(id)}`);
const abc = `${a}, ${b}, ${c}`;
const many = 'more than 1 000 rare sats';
const atStart = 'More than 1 000 rare sats';
const alien = shortenIdentifier(foreign.address);
const toAlien = `to <${foreign.address}>, which is not an address of this wallet.`;
const [firstRareSat] = assetDetails.rareSat.rareSats;

/** As many rare sats as the scan lists of a coin, on its first sats, and more behind them. */
const manyRareSats = {
  moreRareSats: true,
  rareSats: Array.from({ length: 1_000 }, (_, offset) => ({
    ...{ ...firstRareSat, block: offset, sat: `${offset}` },
    offset,
  })),
};
const unread = { incomplete: true };

function inscriptions(count: number) {
  return { inscriptionIds: ids.slice(0, count) };
}
/** Cats #1 to #`count`, all on one sat, the last `unnumbered` of them without a number. */
function cats(count: number, unnumbered = 0) {
  const records = Array.from({ length: count }, (_, index) => ({
    catId: parseCatId(`${index}`.padStart(64, 'c')),
    number: index < count - unnumbered ? index + 1 : null,
    sat: 1234,
  }));
  return { catIds: records.map(({ catId }) => catId), cats: records, catSat: 1234 };
}

interface Request {
  type?: number;
  /** What the coin holds. */
  value?: bigint;
  /** Another coin of ours, before it. */
  before?: bigint;
  /** What somebody else pays, behind it. */
  paid?: bigint;
  outputs: [to: { script: string; address: string | null }, value: bigint][];
}
const wholeCoin: Request = { outputs: [[foreign, 5_000n]] };

function onTheWay(carried: Partial<UtxoAssetDetail>, request: Request) {
  const { before, outputs, paid, type = ALL, value = 5_000n } = request;
  const inputValues = [before, value, paid].flatMap(amount => amount ?? []);
  const assets = { ...unnamedAssetDetail, ...carried };
  const position = before === undefined ? 0 : 1;
  return assetsOnTheWay({
    tx: { inputValues, outputs: outputs.map(([to, amount]) => ({ ...to, value: amount })) },
    coins: [
      {
        ...{ position, outpoint: 'the coin', isOurs: true, signedFor: null },
        scope: signatureScopeOf(type),
        carries: assetsCarried({ state: 'assets', assets }),
      },
    ],
    proven: inputValues.map(() => true),
    wallet: { own: new Set([home.address, otherAccount.address]), home: [home.address] },
  });
}
/** The names and numbers hold spaces that do not break. */
function read(parts: TextPart[]): string {
  return parts
    .map(part => (typeof part === 'string' ? part : `<${part.address}>`))
    .join('')
    .replaceAll(/[\u00a0\u2009\u202f]/gu, ' ');
}
/** The lines and the statement of the box, or the lines that stand without one. */
function said(carried: Partial<UtxoAssetDetail>, request: Request): string[] {
  const { assets, info } = onTheWay(carried, request);
  const boxes = assets.flatMap(risk => {
    const { lines, statement } = assetsText(risk, {
      formatAmount: amount => `${amount} sats`,
      shorten: shortenIdentifier,
    });
    return [...lines, [statement]];
  });
  return [...boxes, ...info.flatMap(infoText)].map(read);
}

const toFee: Request = { outputs: [] };
const toData: Request = { outputs: [[data, 5_000n]] };
const sale: Request = {
  paid: 20_000n,
  outputs: [
    [foreign, 5_000n],
    [home, 15_000n],
  ],
};
const exchange: Request = { type: SINGLE_ANYONECANPAY, outputs: [[home, 9_000n]] };
const openForCoins: Request = { type: ALL_ANYONECANPAY, outputs: [[home, 5_000n]] };
const split: Request = {
  outputs: [
    [home, 3_000n],
    [foreign, 2_000n],
  ],
};

describe('content nobody could name stands at the end of a sentence, never behind a count', () => {
  const unnamed = `${abc} and whatever else is on this coin`;
  it.each<[string, Request, string[]]>([
    [
      'the whole coin to one address',
      wholeCoin,
      [
        `${unnamed} go ${toAlien}`,
        `I give away ${unnamed} and the 5000 sats they sit on to ${alien}.`,
      ],
    ],
    [
      'a sale',
      sale,
      [
        `${unnamed} go to <${foreign.address}>. You get 15000 sats.`,
        `I give away ${unnamed} and the 5000 sats they sit on to ${alien} for 15000 sats.`,
      ],
    ],
    [
      'an exchange with whoever completes it',
      exchange,
      [
        `Whoever completes this transaction gets ${unnamed}. You get 9000 sats at <${home.address}>.`,
        `I give away ${unnamed} and the 5000 sats they sit on for 9000 sats.`,
      ],
    ],
    [
      'the fee',
      toFee,
      [
        `${unnamed} go to the miner as fee and are lost.`,
        'If runes are on this coin, they go to an output nobody can spend and are lost.',
        `I know that ${unnamed} go to the miner as fee and are lost.`,
      ],
    ],
    [
      'an output nobody can spend',
      toData,
      [
        `${unnamed} go to an output nobody can spend, and are lost.`,
        `I know that ${unnamed} go to an output nobody can spend, and are lost.`,
      ],
    ],
    [
      'others can change it',
      openForCoins,
      [
        `Others can change this transaction so that ${unnamed} go to someone else.`,
        `I understand that I may lose ${unnamed}.`,
      ],
    ],
    [
      'a part of the coin',
      split,
      [
        `Part of this coin goes ${toAlien} ${unnamed} may be on that part.`,
        `I know that ${unnamed} may go to ${alien}.`,
      ],
    ],
    [
      'another account of this wallet, without a tick',
      { outputs: [[otherAccount, 5_000n]] },
      [`${unnamed} go to <${otherAccount.address}>, an address of another account of this wallet.`],
    ],
  ])('%s', (_, request, sentences) => {
    expect(said({ ...inscriptions(3), ...unread }, request)).toEqual(sentences);
  });

  it('beside one name, and beside more than three', () => {
    expect(said({ ...inscriptions(1), ...unread }, wholeCoin)).toEqual([
      `${a} and whatever else is on this coin go ${toAlien}`,
      `I give away ${a} and whatever else is on this coin and the 5000 sats they sit on to ${alien}.`,
    ]);
    expect(said({ ...inscriptions(5), ...unread }, wholeCoin)[0]).toBe(
      `${abc}, 2 more and whatever else is on this coin go ${toAlien}`
    );
  });

  it('several reasons at once: "else" where the same sentence names something', () => {
    const { runeNames, runeBalances } = assetDetails.rune;
    const [name] = runeNames;
    const carried = { ...inscriptions(3), runeNames, runeBalances, ...unread };
    const request: Request = {
      before: 1_000n,
      outputs: [
        [foreign, 500n],
        [home, 500n],
      ],
    };
    expect(said(carried, request)).toEqual([
      `${unnamed} go to the miner as fee and are lost.`,
      `Rune ${name} 1 ⧉ goes ${toAlien}`,
      `If runes are on this coin, they go ${toAlien}`,
      `I know that ${unnamed} go to the miner as fee and are lost, and that Rune ${name} 1 ⧉ goes to ${alien}.`,
    ]);
    // The inscription is on a sat whose way is fixed, and runes would have none that is.
    const single: Request = { type: SINGLE, paid: 1_000n, outputs: [[foreign, 5_000n]] };
    expect(said({ ...inscriptions(1), ...unread }, single)).toEqual([
      `${a} goes ${toAlien}`,
      'Others can change this transaction so that whatever is on this coin goes to someone else.',
      `I know that ${a} goes to ${alien}, and that I may lose whatever else is on this coin.`,
    ]);
  });
});

describe('more rare sats than the scan lists are one entry, never behind a count', () => {
  it.each<[string, Request, string[]]>([
    [
      'the whole coin to one address',
      wholeCoin,
      [
        `${atStart} go ${toAlien}`,
        `I give away ${many} and the 5000 sats they sit on to ${alien}.`,
      ],
    ],
    [
      'a sale',
      sale,
      [
        `${atStart} go to <${foreign.address}>. You get 15000 sats.`,
        `I give away ${many} and the 5000 sats they sit on to ${alien} for 15000 sats.`,
      ],
    ],
    [
      'an exchange with whoever completes it',
      exchange,
      [
        `Whoever completes this transaction gets ${many}. You get 9000 sats at <${home.address}>.`,
        `I give away ${many} and the 5000 sats they sit on for 9000 sats.`,
      ],
    ],
    [
      'the fee',
      toFee,
      [
        `${atStart} go to the miner as fee and are lost.`,
        `I know that ${many} go to the miner as fee and are lost.`,
      ],
    ],
    [
      'an output nobody can spend',
      toData,
      [
        `${atStart} go to an output nobody can spend, and are lost.`,
        `I know that ${many} go to an output nobody can spend, and are lost.`,
      ],
    ],
    [
      'others can change it',
      openForCoins,
      [
        `Others can change this transaction so that ${many} go to someone else.`,
        `I understand that I may lose ${many}.`,
      ],
    ],
    [
      'a coin that is split: every place in the lines and in the tick',
      {
        outputs: [
          [home, 1_000n],
          [foreign, 2_000n],
          [data, 1_000n],
        ],
      },
      [
        `Part of this coin goes to the miner as fee. ${atStart} may be on that part.`,
        `Part of this coin goes to an output nobody can spend. ${atStart} may be on that part.`,
        `Part of this coin goes ${toAlien} ${atStart} may be on that part.`,
        `I know that this coin carries ${many}, and that any of them may go to the miner as fee and be lost, go to an output nobody can spend and be lost, or go to ${alien}.`,
      ],
    ],
    [
      'another account of this wallet, without a tick',
      { outputs: [[otherAccount, 5_000n]] },
      [`${atStart} go to <${otherAccount.address}>, an address of another account of this wallet.`],
    ],
  ])('%s', (_, request, sentences) => {
    expect(said(manyRareSats, request)).toEqual(sentences);
  });

  it('beside three names, beside four, and beside content nobody could name', () => {
    expect(said({ ...inscriptions(3), ...manyRareSats }, wholeCoin)[0]).toBe(
      `${abc} and ${many} go ${toAlien}`
    );
    expect(said({ ...inscriptions(5), ...manyRareSats }, wholeCoin)[0]).toBe(
      `${atStart}, ${abc} and 2 more go ${toAlien}`
    );
    expect(said({ ...inscriptions(5), ...manyRareSats, ...unread }, wholeCoin)[0]).toBe(
      `${atStart}, ${abc}, 2 more and whatever else is on this coin go ${toAlien}`
    );
    expect(said({ ...manyRareSats, ...unread }, wholeCoin)[1]).toBe(
      `I give away ${many} and whatever else is on this coin and the 5000 sats they sit on to ${alien}.`
    );
  });

  it('stand with what the coin carries before the places they may go to', () => {
    const carries = `this coin carries ${many}`;
    const toTwo: Request = {
      outputs: [
        [home, 1_000n],
        [foreign, 2_000n],
      ],
    };
    const anyToTwo = `any of them may go to the miner as fee and be lost, or go to ${alien}`;
    const toMiner = 'may go to the miner as fee and be lost';
    expect(said(manyRareSats, split).at(-1)).toBe(
      `I know that ${carries}, and that any of them may go to ${alien}.`
    );
    expect(said(manyRareSats, toTwo).at(-1)).toBe(`I know that ${carries}, and that ${anyToTwo}.`);
    expect(said({ ...inscriptions(1), ...manyRareSats }, toTwo).at(-1)).toBe(
      `I know that ${a} ${toMiner}, that ${carries}, and that ${anyToTwo}.`
    );
    expect(said({ ...inscriptions(1), ...manyRareSats, ...unread }, toTwo).at(-1)).toBe(
      `I know that ${a} and whatever else is on this coin ${toMiner}, that ${carries}, and that ${anyToTwo}.`
    );
    expect(said({ ...manyRareSats, ...unread }, toTwo).at(-1)).toBe(
      `I know that ${carries}, that ${anyToTwo}, and that whatever else is on this coin ${toMiner}.`
    );
  });

  it('are known content: no line about runes that could be there, and no tick for them', () => {
    const runesWouldLeave: Request = {
      before: 1_000n,
      outputs: [
        [foreign, 1_000n],
        [home, 5_000n],
      ],
    };
    // The coin itself goes into an output of ours that the signature fixes.
    const single: Request = {
      ...{ type: SINGLE, paid: 1_000n },
      outputs: [
        [home, 5_000n],
        [foreign, 1_000n],
      ],
    };
    expect(said(manyRareSats, runesWouldLeave)).toEqual([]);
    expect(said(manyRareSats, single)).toEqual([]);
    expect(said({ ...manyRareSats, ...unread }, single).at(-1)).toBe(
      'I understand that I may lose whatever is on this coin.'
    );
    expect(said({ ...manyRareSats, ...unread }, runesWouldLeave)).toEqual([
      `If runes are on this coin, they go ${toAlien}`,
      `I know that whatever is on this coin may go to ${alien}.`,
    ]);
  });
});

describe('a tick for runes falls away only where the answer about runes was read', () => {
  const outpoint = `${'7'.repeat(64)}:0`;
  const { ord, cat21Ord } = ordAnswers.manyRareSats;
  const { runeNames } = assetDetails.rune;
  const rune = { [runeNames[0]]: { amount: 1, divisibility: 0, symbol: '⧉' } };
  // The coin comes back whole, and the first output takes its runes.
  const runesWouldLeave: Request = {
    before: 1_000n,
    outputs: [
      [foreign, 1_000n],
      [home, 5_000n],
    ],
  };
  const maybeRunes = [
    `If runes are on this coin, they go ${toAlien}`,
    `I know that whatever is on this coin may go to ${alien}.`,
  ];
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each<[string, OutputAnswers, string[]]>([
    ['every answer is there', { ord, cat21Ord }, []],
    ['ord has no answer about runes', { ord: { ...ord, runes: null }, cat21Ord }, maybeRunes],
    ['ord has not indexed the coin', { ord: { ...ord, indexed: false }, cat21Ord }, maybeRunes],
    [
      'cat21-ord has not indexed the coin',
      { ord, cat21Ord: { ...cat21Ord, indexed: false } },
      maybeRunes,
    ],
    [
      'one rune is on it',
      { ord: { ...ord, runes: rune }, cat21Ord },
      [
        `Rune ${runeNames[0]} 1 ⧉ goes ${toAlien}`,
        `I know that Rune ${runeNames[0]} 1 ⧉ goes to ${alien}.`,
      ],
    ],
  ])('a long list of rare sats, and %s', async (_, answers, sentences) => {
    vi.stubGlobal('fetch', ordOutputFetch({ [outpoint]: answers }));
    const scan = await classifyOutpointAt(outpoint, mainnetIndexes);
    if (typeof scan === 'string' || !scan.assets) throw new Error('nothing was found');
    expect(scan.assets.moreRareSats).toBe(true);
    expect(said(scan.assets, runesWouldLeave)).toEqual(sentences);
  });
});

describe('a cat never stands behind a count', () => {
  it('stands first where the sentence counts, and takes one of the three names', () => {
    expect(said({ ...inscriptions(3), ...cats(1) }, wholeCoin)).toEqual([
      `Cat #1, ${a}, ${b} and 1 more go ${toAlien}`,
      `I give away Cat #1, ${a}, ${b} and 1 more and the 5000 sats they sit on to ${alien}.`,
    ]);
    expect(said({ ...inscriptions(3), ...cats(1) }, exchange)[0]).toBe(
      `Whoever completes this transaction gets Cat #1, ${a}, ${b} and 1 more. You get 9000 sats at <${home.address}>.`
    );
  });

  it('is named beside others of its kind, each of them', () => {
    expect(said(cats(5), wholeCoin)[0]).toBe(
      `Cat #1, Cat #2, Cat #3, Cat #4 and Cat #5 go ${toAlien}`
    );
    expect(said({ ...inscriptions(2), ...cats(4) }, wholeCoin)[0]).toBe(
      `Cat #1, Cat #2, Cat #3, Cat #4 and 2 more go ${toAlien}`
    );
  });

  it('is named up to ten, and from eleven on all of them are one entry that stands first', () => {
    const ten = Array.from({ length: 10 }, (_, index) => `Cat #${index + 1}`);
    expect(said(cats(10), wholeCoin)[0]).toBe(
      `${ten.slice(0, 9).join(', ')} and Cat #10 go ${toAlien}`
    );
    expect(said(cats(11), wholeCoin)[0]).toBe(`11 cats go ${toAlien}`);
    expect(said(cats(12), wholeCoin)).toEqual([
      `12 cats go ${toAlien}`,
      `I give away 12 cats and the 5000 sats they sit on to ${alien}.`,
    ]);
    expect(said({ ...inscriptions(1), ...cats(12) }, wholeCoin)[0]).toBe(
      `12 cats and ${a} go ${toAlien}`
    );
    expect(said({ ...inscriptions(4), ...cats(11), ...unread }, wholeCoin)[0]).toBe(
      `11 cats, ${a}, ${b}, 2 more and whatever else is on this coin go ${toAlien}`
    );
  });

  it('counts with the others when its number is not known, and has its id in the list', () => {
    expect(said(cats(11, 2), wholeCoin)[0]).toBe(`11 cats go ${toAlien}`);
    const [{ assets }] = onTheWay(cats(11, 2), wholeCoin).assets;
    expect(assets.map(({ behindCount }) => read([behindCount ?? '']))).toEqual([
      ...Array.from({ length: 9 }, (_, index) => `Cat #${index + 1}`),
      `The cat minted in ${'9'.padStart(64, 'c')}`,
      `The cat minted in ${'10'.padStart(64, 'c')}`,
    ]);
    expect(onTheWay(cats(10), wholeCoin).assets[0].assets[0].behindCount).toBeNull();
  });

  it('stands before the rare sats and the content nobody could name', () => {
    expect(said({ ...inscriptions(4), ...cats(1), ...manyRareSats, ...unread }, wholeCoin)[0]).toBe(
      `Cat #1, ${many}, ${a}, ${b}, 2 more and whatever else is on this coin go ${toAlien}`
    );
  });
});

describe('a sentence without a count', () => {
  it('keeps the order of the window: up to three names, a cat behind an inscription', () => {
    expect(said({ ...inscriptions(2), ...cats(1) }, wholeCoin)[0]).toBe(
      `${a}, ${b} and Cat #1 go ${toAlien}`
    );
    expect(said(inscriptions(3), wholeCoin)[0]).toBe(`${a}, ${b} and ${c} go ${toAlien}`);
  });

  it('counts more than three names that are none of these', () => {
    expect(said(inscriptions(4), wholeCoin)[0]).toBe(`${abc} and 1 more go ${toAlien}`);
  });
});

describe('the part of a statement with content nobody could name', () => {
  it('stands last, behind the names that "else" refers to', () => {
    // Its rare sat has a place of its own, the rest may be on the part for the miner.
    const placed = { ...firstRareSat, block: 9, offset: 0 };
    const carried = { rareSats: [placed], ...unread };
    const request: Request = { outputs: [[foreign, 4_000n]] };
    expect(said(carried, request).at(-1)).toBe(
      `I know that the uncommon sat from block 9 goes to ${alien}, and that whatever else is on this coin may go to the miner as fee and be lost.`
    );
  });
});
