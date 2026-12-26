import { SigHash } from '@scure/btc-signer';

import { type AssetTarget, type TargetReason, targetsOf } from './asset-destination';
import { type PlacedAsset, signatureScopeOf } from './signature-scope';

/* Where each asset of a coin goes: one row per case, with the coins before it
   and the outputs in their order. */

const home = { script: '0014aa', address: 'bc1q-home' };
const otherAccount = { script: '0014bb', address: 'bc1q-other-account' };
const foreign = { script: '0014cc', address: 'bc1q-foreign' };
const second = { script: '0014dd', address: 'bc1q-second' };
const bare = { script: '51', address: null };
const data = { script: '6a0461626364', address: null };
const runeMessage = { script: '6a5d0214', address: null };

const { ALL, ALL_ANYONECANPAY, DEFAULT, SINGLE, SINGLE_ANYONECANPAY } = SigHash;

type Paid = [to: { script: string; address: string | null }, value: bigint];
interface Request {
  /** The value of each coin, in order. */
  coins?: bigint[];
  /** The position of the coin with the asset. */
  at?: number;
  outputs: Paid[];
  type?: number;
  /** Positions of coins nobody proved. */
  unproven?: number[];
}

const cat: PlacedAsset = { kind: 'sat', offset: null };
const rune: PlacedAsset = { kind: 'rune' };
const unknown: PlacedAsset = { kind: 'unknown' };
function rareSat(offset: bigint): PlacedAsset {
  return { kind: 'sat', offset };
}

function targets(
  asset: PlacedAsset,
  { coins = [546n], at = 0, outputs, type = ALL, unproven = [] }: Request
): AssetTarget[] {
  const scope = signatureScopeOf(type);
  if (!scope) throw new Error(`No scope for type ${type}`);
  return targetsOf({
    tx: {
      inputValues: coins,
      outputs: outputs.map(([{ script, address }, value]) => ({ script, address, value })),
    },
    signed: { position: at, scope },
    asset,
    proven: coins.map((_, position) => !unproven.includes(position)),
    own: new Set([home.address, otherAccount.address]),
    home: [home.address],
  });
}

/**
 * `foreign@0`, `foreign@0?` where the asset may be on another part of its coin,
 * and `foreign@0 runes` where no sat of the coin goes and runes would.
 */
function read({ isCertain, isOnlyForRunes, output, reason }: AssetTarget): string {
  const extent = isOnlyForRunes ? ' runes' : '?';
  return `${reason}${output ? `@${output.vout}` : ''}${isCertain ? '' : extent}`;
}

describe('where an asset goes', () => {
  it.each<[string, PlacedAsset, Request, string[]]>([
    ['everything to us', cat, { outputs: [[home, 546n]] }, []],
    ['a taproot signature, everything to us', cat, { outputs: [[home, 546n]], type: DEFAULT }, []],
    ['another account of this wallet', cat, { outputs: [[otherAccount, 546n]] }, ['own-account@0']],
    ['a foreign address', cat, { outputs: [[foreign, 546n]] }, ['foreign@0']],
    ['a script without an address', cat, { outputs: [[bare, 546n]] }, ['foreign@0']],
    ['the fee, without an output', cat, { outputs: [] }, ['fee']],
    [
      'the fee, with a part of the coin',
      cat,
      { coins: [50_000n, 546n], at: 1, outputs: [[home, 50_046n]] },
      ['fee?'],
    ],
    [
      'the fee, wholly behind the outputs',
      cat,
      { coins: [50_000n, 546n], at: 1, outputs: [[home, 50_000n]] },
      ['fee'],
    ],
    ['an output nobody can spend', cat, { outputs: [[data, 546n]] }, ['unspendable@0']],
    [
      'an output nobody can spend, in the middle of the list',
      cat,
      {
        coins: [1_000n, 546n],
        at: 1,
        outputs: [
          [home, 1_000n],
          [data, 546n],
          [home, 0n],
        ],
      },
      ['unspendable@1'],
    ],
    [
      'past an output of no sats that nobody can spend',
      cat,
      {
        outputs: [
          [data, 0n],
          [foreign, 546n],
        ],
      },
      ['foreign@1'],
    ],
    [
      'past an output of no sats of somebody else',
      cat,
      {
        outputs: [
          [foreign, 0n],
          [home, 546n],
        ],
      },
      [],
    ],
    [
      'a payment coin of ours before the cat moves it into the next output',
      cat,
      {
        coins: [50_000n, 546n, 50_000n],
        at: 1,
        outputs: [
          [home, 546n],
          [foreign, 50_000n],
          [home, 49_000n],
        ],
      },
      ['foreign@1'],
    ],
    [
      'a big coin with change to us and a fee',
      cat,
      {
        coins: [100_000n],
        outputs: [
          [foreign, 70_000n],
          [home, 29_500n],
        ],
      },
      ['fee?', 'foreign@0?'],
    ],
    [
      'a big coin over two foreign addresses',
      cat,
      {
        coins: [2_000n],
        outputs: [
          [foreign, 1_000n],
          [second, 1_000n],
        ],
      },
      ['foreign@0?', 'foreign@1?'],
    ],
    [
      'a big coin over two outputs of one foreign address',
      cat,
      {
        coins: [2_000n],
        outputs: [
          [foreign, 1_000n],
          [foreign, 1_000n],
        ],
      },
      ['foreign@0', 'foreign@1'],
    ],
    [
      'a coin over two outputs nobody can spend',
      cat,
      {
        outputs: [
          [data, 500n],
          [runeMessage, 46n],
        ],
      },
      ['unspendable@0', 'unspendable@1'],
    ],
  ])('%s', (_, asset, request, expected) => {
    expect(targets(asset, request).map(read)).toEqual(expected);
  });

  const split: Paid[] = [
    [foreign, 1_000n],
    [home, 500n],
  ];
  it.each<[string, bigint, string[]]>([
    ['the first sat of the coin', 0n, ['foreign@0']],
    ['the last sat of an output', 999n, ['foreign@0']],
    ['the first sat of the next one', 1_000n, []],
    ['the last sat of the last output', 1_499n, []],
    ['the first sat of the fee', 1_500n, ['fee']],
    ['the last sat of the coin', 1_999n, ['fee']],
  ])('a known place: %s', (_, offset, expected) => {
    expect(targets(rareSat(offset), { coins: [2_000n], outputs: split }).map(read)).toEqual(
      expected
    );
  });

  it('a place that is not on the coin is not known', () => {
    expect(targets(rareSat(2_000n), { coins: [2_000n], outputs: split })).toEqual(
      targets(cat, { coins: [2_000n], outputs: split })
    );
  });

  it.each<[string, PlacedAsset, Request, string[]]>([
    ['to the first output', rune, { outputs: [[foreign, 546n]] }, ['foreign@0']],
    [
      'past an output nobody can spend',
      rune,
      {
        coins: [2_000n],
        outputs: [
          [data, 0n],
          [home, 546n],
          [foreign, 546n],
        ],
      },
      [],
    ],
    [
      'to the first output, whatever coin comes before',
      rune,
      {
        coins: [50_000n, 546n],
        at: 1,
        outputs: [
          [home, 546n],
          [foreign, 50_000n],
        ],
        unproven: [0],
      },
      [],
    ],
    ['lost where no output can hold them', rune, { outputs: [[data, 0n]] }, ['unspendable']],
    [
      'by a message this wallet does not read',
      rune,
      {
        outputs: [
          [home, 546n],
          [runeMessage, 0n],
        ],
      },
      ['unchecked-runes'],
    ],
  ])('runes go %s', (_, asset, request, expected) => {
    expect(targets(asset, request).map(read)).toEqual(expected);
  });

  it('a rune message says nothing about a cat on the same coin', () => {
    const request: Request = {
      coins: [50_000n, 546n],
      at: 1,
      outputs: [
        [home, 50_000n],
        [runeMessage, 0n],
      ],
    };
    expect(targets(cat, request).map(read)).toEqual(['fee']);
    expect(targets(rune, request).map(read)).toEqual(['unchecked-runes']);
    expect(targets(unknown, request).map(read)).toEqual(['fee', 'unchecked-runes']);
  });

  it.each<[string, Request, string[]]>([
    ['to us', { outputs: [[home, 546n]] }, []],
    ['to a foreign address, sats and runes alike', { outputs: [[foreign, 546n]] }, ['foreign@0']],
    [
      'to a foreign address by its runes alone',
      {
        coins: [50_000n, 546n],
        at: 1,
        outputs: [
          [foreign, 50_000n],
          [home, 546n],
        ],
      },
      ['foreign@0 runes'],
    ],
    [
      'to a foreign address by its runes alone, behind a coin nobody proved',
      {
        coins: [50_000n, 546n],
        at: 1,
        outputs: [
          [foreign, 50_000n],
          [home, 546n],
        ],
        unproven: [0],
      },
      ['foreign@0 runes', 'unchecked-coin'],
    ],
    [
      'to one foreign address, by its sats and its runes in two outputs',
      {
        coins: [50_000n, 546n],
        at: 1,
        outputs: [
          [foreign, 50_000n],
          [foreign, 546n],
        ],
      },
      ['foreign@1', 'foreign@0'],
    ],
    [
      'into the fee with the whole coin, while no output can hold runes',
      { outputs: [[data, 0n]] },
      ['fee', 'unspendable runes'],
    ],
    [
      'to a foreign address with the whole coin, while runes would go to us',
      {
        coins: [50_000n, 546n],
        at: 1,
        outputs: [
          [home, 50_000n],
          [foreign, 546n],
        ],
      },
      ['foreign@1'],
    ],
    [
      'to a foreign address with a part of the coin, and runes too',
      {
        outputs: [
          [foreign, 500n],
          [home, 46n],
        ],
      },
      ['foreign@0?'],
    ],
  ])('unknown content goes %s', (_, request, expected) => {
    expect(targets(unknown, request).map(read)).toEqual(expected);
  });

  it.each<[string, Omit<Request, 'outputs'>, string[]]>([
    ['before it', { at: 1, unproven: [0] }, ['unchecked-coin']],
    ['after it', { at: 0, unproven: [1] }, []],
    ['that is its own', { at: 1, unproven: [1] }, []],
  ])('a coin nobody proved %s', (_, request, expected) => {
    const outputs: Paid[] = [[home, 2_000n]];
    expect(targets(cat, { coins: [1_000n, 1_000n], ...request, outputs }).map(read)).toEqual(
      expected
    );
  });

  it.each<[string, number, Paid[], string[]]>([
    ['ALL with ANYONECANPAY, to us', ALL_ANYONECANPAY, [[home, 546n]], ['can-change']],
    [
      'ALL with ANYONECANPAY, to a foreign address',
      ALL_ANYONECANPAY,
      [[foreign, 546n]],
      ['foreign@0', 'can-change'],
    ],
    ['SINGLE with ANYONECANPAY, for less', SINGLE_ANYONECANPAY, [[home, 500n]], ['can-change']],
    ['SINGLE, inside its output, to us', SINGLE, [[home, 546n]], []],
    ['SINGLE, inside its output, to a foreign address', SINGLE, [[foreign, 546n]], ['foreign@0']],
    ['SINGLE, larger than its output', SINGLE, [[home, 500n]], ['can-change']],
  ])('a signature that leaves something open: %s', (_, type, outputs, expected) => {
    expect(targets(cat, { type, outputs }).map(read)).toEqual(expected);
  });

  it('a signature for no output has no scope, so the wallet makes none', () => {
    expect(signatureScopeOf(SigHash.NONE)).toBeNull();
  });

  it('the heaviest reason comes first', () => {
    const request: Request = {
      coins: [4_000n],
      outputs: [
        [otherAccount, 1_000n],
        [foreign, 1_000n],
        [data, 1_000n],
      ],
      type: ALL_ANYONECANPAY,
    };
    const reasons: TargetReason[] = ['fee', 'unspendable', 'foreign', 'can-change', 'own-account'];
    expect(targets(cat, request).map(({ reason }) => reason)).toEqual(reasons);
  });

  it('names the output with its script and address', () => {
    expect(targets(cat, { outputs: [[foreign, 546n]] })[0].output).toEqual({ vout: 0, ...foreign });
  });
});
