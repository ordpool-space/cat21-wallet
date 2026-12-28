import { SigHash } from '@scure/btc-signer';
import { shortenIdentifier } from 'ordpool-sdk/core';

import { type TextPart, assetsText, infoText } from './asset-texts';
import { type CoinOnTheWay, assetsOnTheWay } from './assets-on-the-way';
import type { OutputsFixed } from './carried-signatures';
import { type PlacedAsset, signatureScopeOf } from './signature-scope';

/* What the window says about the assets of each coin and what it asks to tick:
   one row per case, with the coins and the outputs in their order. */

const home = { script: '0014aa', address: 'bc1qhome000000000000000000000000000home' };
const otherAccount = { script: '0014bb', address: 'bc1qother00000000000000000000000000other' };
const foreign = { script: '0014cc', address: 'bc1qalien00000000000000000000000000alien' };
const second = { script: '0014dd', address: 'bc1qsecond000000000000000000000000second' };
const bare = { script: '51', address: null };
const data = { script: '6a0461626364', address: null };
const runeMessage = { script: '6a5d0214', address: null };
const { ALL, ALL_ANYONECANPAY, SINGLE, SINGLE_ANYONECANPAY } = SigHash;

type Asset = [name: string, asset: PlacedAsset];
const cat: Asset = ['Cat #5', { kind: 'sat', offset: null }];
const rune: Asset = ['100 RUNE', { kind: 'rune' }];
function rareSat(offset: bigint): Asset {
  return ['the uncommon sat from block 9', { kind: 'sat', offset }];
}

interface Coin {
  value: bigint;
  /** Nothing on it, when left out. */
  assets?: Asset[];
  isIncomplete?: boolean;
  /** `null`: not signed now. */
  type?: number | null;
  signedFor?: OutputsFixed;
  whose?: 'ours' | 'own rules' | 'foreign';
  isUnproven?: boolean;
}
type Paid = [to: { script: string; address: string | null }, value: bigint];

function follow(coins: Coin[], outputs: Paid[]) {
  return assetsOnTheWay({
    tx: {
      inputValues: coins.map(({ value }) => value),
      outputs: outputs.map(([{ address, script }, value]) => ({ address, script, value })),
    },
    coins: coins.flatMap((coin, position): CoinOnTheWay[] => {
      const { assets = [], isIncomplete = false, signedFor = null, type = ALL, whose } = coin;
      if (whose === 'foreign') return [];
      const named = assets.map(([name, asset]) => ({
        ...{ name, fullName: name, asset },
        ...{ inSentence: name, isSeveral: false, namedKind: 'other' as const },
        behindCount: null,
      }));
      return [
        {
          position,
          outpoint: `${position}`,
          scope: type === null ? null : signatureScopeOf(type),
          signedFor,
          isOurs: whose !== 'own rules',
          carries: { assets: named, isComplete: !isIncomplete },
        },
      ];
    }),
    proven: coins.map(({ isUnproven }) => !isUnproven),
    wallet: { own: new Set([home.address, otherAccount.address]), home: [home.address] },
  });
}
const args = {
  formatAmount: (amount: bigint) => `${amount} sats`,
  shorten: shortenIdentifier,
};
function read(parts: TextPart[]): string {
  return parts.map(part => (typeof part === 'string' ? part : `<${part.address}>`)).join('');
}
/** The lines and the statement of each box, then the lines without one. */
function said(coins: Coin[], outputs: Paid[]) {
  const { assets, info } = follow(coins, outputs);
  return {
    boxes: assets.map(risk => {
      const { lines, statement } = assetsText(risk, args);
      return [...lines.map(read), statement];
    }),
    info: info.flatMap(coin => infoText(coin).map(read)),
  };
}

const onlyCat = { value: 546n, assets: [cat] };
const mayLose = 'I understand that I may lose Cat #5.';

describe('the box for the assets of a coin', () => {
  it.each<[string, Coin[], Paid[], string[]]>([
    [
      'the fee',
      [onlyCat],
      [],
      [
        'Cat #5 goes to the miner as fee and is lost.',
        'I know that Cat #5 goes to the miner as fee and is lost.',
      ],
    ],
    [
      'a part to the fee',
      [{ value: 50_000n }, onlyCat],
      [[home, 50_046n]],
      [
        'Part of this coin goes to the miner as fee. Cat #5 may be on that part.',
        'I know that Cat #5 may go to the miner as fee and be lost.',
      ],
    ],
    [
      'an output nobody can spend',
      [onlyCat],
      [[data, 546n]],
      [
        'Cat #5 goes to an output nobody can spend, and is lost.',
        'I know that Cat #5 goes to an output nobody can spend, and is lost.',
      ],
    ],
    [
      'a part to an output nobody can spend',
      [onlyCat],
      [
        [home, 500n],
        [data, 46n],
      ],
      [
        'Part of this coin goes to an output nobody can spend. Cat #5 may be on that part.',
        'I know that Cat #5 may go to an output nobody can spend, and be lost.',
      ],
    ],
    [
      'a foreign address, without a payment',
      [onlyCat],
      [[foreign, 546n]],
      [
        `Cat #5 goes to <${foreign.address}>, which is not an address of this wallet.`,
        'I give away Cat #5 and the 546 sats it sits on to bc1qalie…000alien.',
      ],
    ],
    [
      'a script without an address',
      [onlyCat],
      [[bare, 546n]],
      [
        'Cat #5 goes to a script without an address, which is not an address of this wallet.',
        'I give away Cat #5 and the 546 sats it sits on to a script without an address.',
      ],
    ],
    [
      'a part to a foreign address',
      [{ value: 1_000n, assets: [cat] }],
      [
        [home, 600n],
        [foreign, 400n],
      ],
      [
        `Part of this coin goes to <${foreign.address}>, which is not an address of this wallet. Cat #5 may be on that part.`,
        'I know that Cat #5 may go to bc1qalie…000alien.',
      ],
    ],
    [
      'one foreign address in two outputs, the whole coin',
      [{ value: 1_000n, assets: [cat] }],
      [
        [foreign, 600n],
        [foreign, 400n],
      ],
      [
        `Cat #5 goes to <${foreign.address}>, which is not an address of this wallet.`,
        'I know that Cat #5 goes to bc1qalie…000alien.',
      ],
    ],
    [
      'a known sat to a foreign address, the rest of its coin to us',
      [{ value: 1_000n, assets: [rareSat(700n)] }],
      [
        [home, 600n],
        [foreign, 400n],
      ],
      [
        `The uncommon sat from block 9 goes to <${foreign.address}>, which is not an address of this wallet.`,
        'I know that the uncommon sat from block 9 goes to bc1qalie…000alien.',
      ],
    ],
    [
      'a sale',
      [onlyCat, { value: 20_000n, whose: 'foreign' }],
      [
        [foreign, 546n],
        [home, 15_000n],
      ],
      [
        `Cat #5 goes to <${foreign.address}>. You get 15000 sats.`,
        'I give away Cat #5 and the 546 sats it sits on to bc1qalie…000alien for 15000 sats.',
      ],
    ],
    [
      'a sale with a coin of ours beside it, which is no part of the price',
      [onlyCat, { value: 1_000n }, { value: 20_000n, whose: 'foreign' }],
      [
        [foreign, 546n],
        [home, 16_000n],
      ],
      [
        `Cat #5 goes to <${foreign.address}>. You get 15000 sats.`,
        'I give away Cat #5 and the 546 sats it sits on to bc1qalie…000alien for 15000 sats.',
      ],
    ],
    [
      'our own change, which is no payment',
      [onlyCat, { value: 10_000n }],
      [
        [foreign, 546n],
        [home, 9_000n],
      ],
      [
        `Cat #5 goes to <${foreign.address}>, which is not an address of this wallet.`,
        'I give away Cat #5 and the 546 sats it sits on to bc1qalie…000alien.',
      ],
    ],
    [
      'a sale beside a coin with rules of its own: no price',
      [onlyCat, { value: 5_000n, whose: 'own rules' }, { value: 20_000n, whose: 'foreign' }],
      [
        [foreign, 546n],
        [home, 15_000n],
      ],
      [
        `Cat #5 goes to <${foreign.address}>, which is not an address of this wallet.`,
        'I give away Cat #5 and the 546 sats it sits on to bc1qalie…000alien.',
      ],
    ],
    [
      'a rune message',
      [{ value: 546n, assets: [rune] }],
      [
        [home, 546n],
        [runeMessage, 0n],
      ],
      [
        'This transaction has instructions for runes that this wallet does not read. Where 100 RUNE goes could not be checked.',
        'I understand that I may lose 100 RUNE.',
      ],
    ],
    [
      'runes that leave while their coin stays',
      [{ value: 1_000n }, { value: 546n, assets: [rune] }],
      [
        [foreign, 1_000n],
        [home, 546n],
      ],
      [
        `100 RUNE goes to <${foreign.address}>, which is not an address of this wallet.`,
        'I know that 100 RUNE goes to bc1qalie…000alien.',
      ],
    ],
    [
      'a coin before it that nobody proved',
      [{ value: 1_000n, whose: 'foreign', isUnproven: true }, onlyCat],
      [[home, 1_546n]],
      [
        'Where Cat #5 goes could not be checked, because another coin of this transaction could not be checked.',
        mayLose,
      ],
    ],
    [
      'a signature that leaves the way open',
      [{ ...onlyCat, type: ALL_ANYONECANPAY }],
      [[home, 546n]],
      ['Others can change this transaction so that Cat #5 goes to someone else.', mayLose],
    ],
    [
      'an open sale',
      [{ ...onlyCat, type: SINGLE_ANYONECANPAY }],
      [[home, 9_000n]],
      [
        `Whoever completes this transaction gets Cat #5. You get 9000 sats at <${home.address}>.`,
        'I give away Cat #5 and the 546 sats it sits on for 9000 sats.',
      ],
    ],
    [
      'a signature for one output of ours and every coin: no sale',
      [{ value: 1_000n }, { ...onlyCat, type: SINGLE }],
      [
        [home, 1_000n],
        [home, 9_000n],
      ],
      ['Others can change this transaction so that Cat #5 goes to someone else.', mayLose],
    ],
    [
      'an open signature that pays somebody else',
      [{ ...onlyCat, type: SINGLE_ANYONECANPAY }],
      [[foreign, 9_000n]],
      ['Others can change this transaction so that Cat #5 goes to someone else.', mayLose],
    ],
    [
      'a foreign address with a signature that lets others add coins: both reasons, one tick',
      [{ ...onlyCat, type: ALL_ANYONECANPAY }],
      [[foreign, 546n]],
      [
        `Cat #5 goes to <${foreign.address}>, which is not an address of this wallet.`,
        'Others can change this transaction so that Cat #5 goes to someone else.',
        'I give away Cat #5 and the 546 sats it sits on to bc1qalie…000alien, and I know that others can still change this transaction.',
      ],
    ],
    [
      'two assets with different reasons: each once in the tick',
      [{ value: 1_000n }, { value: 1_000n, assets: [cat, rune] }],
      [
        [foreign, 500n],
        [home, 500n],
      ],
      [
        'Cat #5 goes to the miner as fee and is lost.',
        `100 RUNE goes to <${foreign.address}>, which is not an address of this wallet.`,
        'I know that Cat #5 goes to the miner as fee and is lost, and that 100 RUNE goes to bc1qalie…000alien.',
      ],
    ],
    [
      'content nobody could name',
      [{ value: 546n, isIncomplete: true }],
      [[foreign, 546n]],
      [
        `Whatever is on this coin goes to <${foreign.address}>, which is not an address of this wallet.`,
        'I give away whatever is on this coin and the 546 sats it sits on to bc1qalie…000alien.',
      ],
    ],
    [
      'content nobody could name, on a coin that comes back while its runes would not',
      [{ value: 1_000n }, { value: 546n, isIncomplete: true }],
      [
        [foreign, 1_000n],
        [home, 546n],
      ],
      [
        `If runes are on this coin, they go to <${foreign.address}>, which is not an address of this wallet.`,
        'I know that whatever is on this coin may go to bc1qalie…000alien.',
      ],
    ],
    [
      'content nobody could name, where nothing can hold runes',
      [{ value: 546n, isIncomplete: true }],
      [[data, 0n]],
      [
        'Whatever is on this coin goes to the miner as fee and is lost.',
        'If runes are on this coin, they go to an output nobody can spend and are lost.',
        'I know that whatever is on this coin goes to the miner as fee and is lost.',
      ],
    ],
    [
      'five assets: three names and a count, and the verb for several',
      [
        {
          value: 546n,
          assets: ['A', 'B', 'C', 'D', 'E'].map((name): Asset => [name, cat[1]]),
        },
      ],
      [],
      [
        'A, B, C and 2 more go to the miner as fee and are lost.',
        'I know that A, B, C and 2 more go to the miner as fee and are lost.',
      ],
    ],
  ])('says for %s', (_, coins, outputs, expected) => {
    expect(said(coins, outputs)).toEqual({ boxes: [expected], info: [] });
  });

  it('names no price when two coins with assets leave', () => {
    const { assets } = follow(
      [onlyCat, { value: 546n, assets: [rune] }, { value: 20_000n, whose: 'foreign' }],
      [
        [foreign, 546n],
        [second, 546n],
        [home, 15_000n],
      ]
    );
    expect(assets.map(({ position, price }) => [position, price])).toEqual([
      [0, null],
      [1, null],
    ]);
  });

  // SINGLE leaves every other output open, a rune message included, which decides where runes go.
  it.each<[string, Partial<Coin>, string[]]>([
    ['runes on it', { assets: [rune] }, ['I understand that I may lose 100 RUNE.']],
    ['a cat on it and nothing unread', { assets: [cat] }, []],
    ['nothing on it', {}, []],
    [
      'content nobody could read',
      { isIncomplete: true },
      ['I understand that I may lose whatever is on this coin.'],
    ],
  ])(
    'SINGLE on the first coin, which goes whole into the first output of ours: %s',
    (_, carried, statements) => {
      const { boxes, info } = said(
        [
          { value: 546n, type: SINGLE, ...carried },
          { value: 1_000n, whose: 'foreign' },
        ],
        [
          [home, 546n],
          [foreign, 1_000n],
        ]
      );
      expect(boxes.map(box => box.at(-1))).toEqual(statements);
      expect(info).toEqual([]);
    }
  );

  it('names no whole coin and no price for runes behind a coin nobody proved', () => {
    function givenAway(isUnproven: boolean) {
      const coins: Coin[] = [
        { value: 1_000n, whose: 'foreign', isUnproven },
        { value: 546n, assets: [rune] },
        { value: 10_000n, whose: 'foreign' },
      ];
      return follow(coins, [
        [foreign, 1_546n],
        [home, 9_000n],
      ]).assets;
    }
    expect(givenAway(false)).toMatchObject([{ isWholeCoin: true, price: 9_000n }]);
    expect(givenAway(true)).toMatchObject([{ isWholeCoin: false, price: null }]);
  });

  it('is one per coin, in the order of the inputs', () => {
    const { assets } = follow([onlyCat, { value: 546n, assets: [rune] }], [[foreign, 1_092n]]);
    expect(assets.map(({ position }) => position)).toEqual([0, 1]);
  });
});

describe('what needs no tick', () => {
  it('is nothing at all where everything comes back to the account', () => {
    expect(said([onlyCat], [[home, 546n]])).toEqual({ boxes: [], info: [] });
  });

  it('is another account of the wallet, in a line', () => {
    expect(said([onlyCat], [[otherAccount, 546n]])).toEqual({
      boxes: [],
      info: [
        `Cat #5 goes to <${otherAccount.address}>, an address of another account of this wallet.`,
      ],
    });
  });

  it('is another account that runes would go to, in a line', () => {
    const coins = [{ value: 1_000n }, { value: 546n, isIncomplete: true }];
    const outputs: Paid[] = [
      [otherAccount, 1_000n],
      [home, 546n],
    ];
    expect(said(coins, outputs)).toEqual({
      boxes: [],
      info: [
        `If runes are on this coin, they go to <${otherAccount.address}>, an address of another account of this wallet.`,
      ],
    });
  });

  it('is a coin of ours that is not signed, in a line', () => {
    expect(said([{ ...onlyCat, type: null }, { value: 1_000n }], [[foreign, 1_546n]])).toEqual({
      boxes: [],
      info: [`Cat #5 goes to <${foreign.address}>, which is not an address of this wallet.`],
    });
  });
});

describe('a coin that carries a signature of ours already', () => {
  it.each<[OutputsFixed, string]>([
    ['every', 'I give away Cat #5 and the 546 sats it sits on to bc1qalie…000alien.'],
    [
      'every-output',
      'I give away Cat #5 and the 546 sats it sits on to bc1qalie…000alien, and I know that others can still change this transaction.',
    ],
    ['one', mayLose],
    ['none', mayLose],
    ['unknown', mayLose],
  ])('needs its tick at once: outputs fixed %s', (signedFor, statement) => {
    const { boxes, info } = said(
      [{ ...onlyCat, type: null, signedFor }, { value: 1_000n }],
      [[foreign, 1_546n]]
    );
    expect(boxes.map(box => box.at(-1))).toEqual([statement]);
    expect(info).toEqual([]);
  });

  it('is no open sale, because its protected output is not known', () => {
    const { assets } = follow(
      [
        { ...onlyCat, type: null, signedFor: 'one' },
        { value: 1_000n, type: SINGLE },
      ],
      [
        [home, 1_000n],
        [home, 546n],
      ]
    );
    expect(assets).toMatchObject([{ position: 0, exchange: null }]);
  });
});
