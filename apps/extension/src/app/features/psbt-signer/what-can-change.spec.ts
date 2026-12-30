import * as btc from '@scure/btc-signer';
import {
  psbtOf,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';
import type { UtxoAssetDetail } from 'ordpool-sdk/core';

import { getPsbtTxInputs, getPsbtTxOutputs } from '@leather.io/bitcoin';

import { assetDetails } from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import type { SignedInputContent } from '@app/features/plain-send-coins/plain-send-coins.types';

import { assetsText } from './asset-texts';
import { unknownAsset } from './assets-on-the-way';
import { planPsbtSigning } from './psbt-signing-plan';
import { assetsCarried, whatCanChange } from './what-can-change';

const home = segwitPayment().address ?? '';
const { ALL_ANYONECANPAY, SINGLE, SINGLE_ANYONECANPAY } = btc.SigHash;

/** The names hold no-break spaces between a word and its number. */
function plainSpaces(text: string): string {
  return text.replaceAll(/[\u00a0\u2009\u202f]/gu, ' ');
}

interface Shown {
  address?: string;
  /** One output for each, in place of one for each coin. */
  paidTo?: { address: string | null; script: string }[];
  amount?: bigint;
  content?: SignedInputContent;
}
const notRead: SignedInputContent = { state: 'unknown', reason: 'HTTP 503' };
/** Every coin says the same: that nobody knows what it carries, unless `content` is another. */
function toConfirm(
  psbtHex: string,
  types: (number | undefined)[],
  { address = home, paidTo, amount = 4_000n, content = notRead }: Shown = {}
) {
  const script = taprootPayment().script;
  const tx = psbtOf(
    types.map((sighashType, index) => ({
      txid: 'ab'.repeat(32),
      index,
      witnessUtxo: { script, amount: 5_000n },
      sighashType,
    })),
    types.map(() => ({ script: segwitPayment().script, amount: 4_000n }))
  );
  const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
  const plan = planPsbtSigning(
    getPsbtTxInputs(tx),
    getPsbtTxOutputs(tx),
    keys,
    { kind: 'own-inputs' },
    [ALL_ANYONECANPAY, SINGLE, SINGLE_ANYONECANPAY]
  );
  expect(plan.refusal).toBeNull();
  return whatCanChange({
    psbtHex,
    plan,
    outputs: (paidTo ?? types.map(() => ({ address, script: '0014' }))).map(to => ({
      ...to,
      amount,
    })),
    unsigned: [],
    proven: types.map(() => true),
    wallet: { own: new Set([home]), home: [home] },
    contentOf: () => content,
  }).assets;
}

describe('the token of a tick', () => {
  function tokensOf(...args: Parameters<typeof toConfirm>) {
    return toConfirm(...args).map(({ token }) => token);
  }

  it('is the same for the same request', () => {
    expect(tokensOf('aa', [SINGLE])).toEqual(tokensOf('aa', [SINGLE]));
  });

  it('is another one for another request, input or sighash type', () => {
    const tokens = [
      ...tokensOf('aa', [SINGLE_ANYONECANPAY, SINGLE_ANYONECANPAY]),
      ...tokensOf('bb', [SINGLE_ANYONECANPAY]),
      ...tokensOf('aa', [ALL_ANYONECANPAY]),
    ];
    expect(new Set(tokens).size).toBe(4);
  });

  it('is another one for another place, amount or content of the same request', () => {
    const inscribed: SignedInputContent = { state: 'assets', assets: assetDetails.inscription };
    const partly = { ...assetDetails.inscription, incomplete: true };
    const manyRareSats = { ...assetDetails.inscription, moreRareSats: true };
    const others: Shown[] = [
      {},
      { address: 'bc1q-foreign', content: { state: 'assets', assets: partly } },
      { address: 'bc1q-foreign', content: { state: 'assets', assets: manyRareSats } },
      { address: 'bc1q-foreign' },
      { address: 'bc1q-foreign', content: inscribed },
      { address: 'bc1q-foreign', amount: 5_000n },
      { address: 'bc1q-another', amount: 5_000n },
      { address: 'bc1q-another', amount: 3_000n },
      { address: 'bc1q-another', content: inscribed },
    ];
    const tokens = others.flatMap(shown => tokensOf('aa', [undefined], shown));
    expect(new Set(tokens).size).toBe(others.length);
  });
});

describe('the token of a tick for a coin that is split', () => {
  const content: SignedInputContent = { state: 'assets', assets: assetDetails.cat };
  const four = ['bc1q-one', 'bc1q-two', 'bc1q-three', 'bc1q-four'];
  function tickOf(addresses: string[], amount: bigint, carried = content) {
    const paidTo = addresses.map(address => ({ address, script: `0014${address}` }));
    return tickTo(paidTo, amount, carried);
  }
  function tickTo(paidTo: Shown['paidTo'], amount: bigint, carried = content) {
    const [risk] = toConfirm('aa', [undefined], { paidTo, amount, content: carried });
    const texts = { formatAmount: String, shorten: (address: string) => address };
    return { token: risk.token, statement: plainSpaces(assetsText(risk, texts).statement) };
  }

  it('is another one for another script without an address, which the sentence names alike', () => {
    const [before, after] = ['b', 'c'].map(digit =>
      tickTo(
        ['a', digit].map(each => ({ address: null, script: `21${each.repeat(66)}ac` })),
        2_500n
      )
    );
    expect(before.statement).toMatch(/ may go to scripts 1 and 2 without an address\.$/u);
    expect(after.statement).toBe(before.statement);
    expect(after.token).not.toBe(before.token);
  });

  it('is another one for another address, also where the sentence only counts them', () => {
    const before = tickOf(four, 1_250n);
    const after = tickOf([...four.slice(0, 3), 'bc1q-another'], 1_250n);
    expect(before.statement).toMatch(/ may go to 4 addresses that are not of this wallet\.$/u);
    expect(after.statement).toBe(before.statement);
    expect(after.token).not.toBe(before.token);
  });

  it('is another one for a part that is a fee, a place less and content nobody read', () => {
    const partly: SignedInputContent = {
      state: 'assets',
      assets: { ...assetDetails.cat, incomplete: true },
    };
    const ticks = [
      tickOf(four.slice(0, 2), 2_500n),
      tickOf(four.slice(0, 2), 2_000n),
      tickOf([four[0], home], 2_500n),
      tickOf(four.slice(0, 2), 2_500n, partly),
    ];
    expect(new Set(ticks.map(({ token }) => token)).size).toBe(4);
    expect(new Set(ticks.map(({ statement }) => statement)).size).toBe(4);
  });
});

describe('what a coin carries', () => {
  it('has the place of each rare sat, behind assets whose sat is not known', () => {
    const { inscription, rareSat, rune } = assetDetails;
    const [first] = rareSat.rareSats;
    const assets = {
      ...inscription,
      ...{ runeNames: rune.runeNames, runeBalances: rune.runeBalances },
      rareSat: rareSat.rareSat,
      rareSats: [
        { ...first, offset: 7 },
        { ...first, offset: 900 },
      ],
    };
    const { assets: named } = assetsCarried({ state: 'assets', assets });
    expect(named.map(({ asset }) => asset)).toEqual([
      { kind: 'sat', offset: null },
      { kind: 'rune' },
      { kind: 'sat', offset: 7n },
      { kind: 'sat', offset: 900n },
    ]);
  });
});

describe('an asset in the sentences of its box', () => {
  /** A signature that fixes every output but no other coin: the asset goes to a foreign address. */
  function saidOf(content: SignedInputContent) {
    const boxes = toConfirm('aa', [undefined], { address: 'bc1qalien', amount: 5_000n, content });
    return boxes.map(risk => {
      const { lines, statement } = assetsText(risk, {
        formatAmount: amount => `${amount} sats`,
        shorten: address => address,
      });
      return [
        ...lines.map(([start]) => (typeof start === 'string' ? start : start.address)),
        statement,
      ];
    });
  }
  function carrying(assets: UtxoAssetDetail): SignedInputContent {
    return { state: 'assets', assets };
  }
  const { cat, inscription, rareSat, rune } = assetDetails;
  const [uncommon] = rareSat.rareSats;
  const [numbered] = cat.cats;
  const unnumbered = { ...numbered, number: null };

  it.each<[string, SignedInputContent, string, string]>([
    ['a cat', carrying(cat), 'Cat #7 goes to ', 'Cat #7'],
    [
      'an inscription',
      carrying(inscription),
      'Inscription abababab…abababi0 goes to ',
      'Inscription abababab…abababi0',
    ],
    ['a rune', carrying(rune), 'Rune UNCOMMON•GOODS 1 ⧉ goes to ', 'Rune UNCOMMON•GOODS 1 ⧉'],
    [
      'a rare sat',
      carrying(rareSat),
      'The uncommon sat from block 390625 goes to ',
      'the uncommon sat from block 390625',
    ],
    [
      'a rare sat of two kinds, once',
      carrying({ ...rareSat, rareSats: [uncommon, { ...uncommon, kind: 'palindrome-2d' }] }),
      'The uncommon sat from block 390625, also a 2D palindrome goes to ',
      'the uncommon sat from block 390625, also a 2D palindrome',
    ],
    [
      'a rare sat the scan names without its place',
      carrying({ ...rareSat, rareSats: [] }),
      'The uncommon sat from block 390625 goes to ',
      'the uncommon sat from block 390625',
    ],
    [
      'a cat without a number behind one with a number',
      carrying({ ...cat, cats: [numbered, unnumbered] }),
      'Cat #7 and a cat whose number is not known go to ',
      'Cat #7 and a cat whose number is not known',
    ],
    [
      'a cat the scan gives by its id alone',
      carrying({ ...cat, cats: [] }),
      'A cat whose number is not known goes to ',
      'a cat whose number is not known',
    ],
    [
      'content nobody knows',
      notRead,
      'Whatever is on this coin goes to ',
      'whatever is on this coin',
    ],
  ])('is %s', (_, content, line, name) => {
    const sits = name.includes(' and ') ? 'they sit' : 'it sits';
    expect(saidOf(content).map(said => said.map(plainSpaces))).toEqual([
      [line, `I give away ${name} and the 5000 sats ${sits} on to bc1qalien.`],
    ]);
  });

  it('is several cats without a number, with the verb for several', () => {
    const content = carrying({ ...cat, cats: [unnumbered, unnumbered] });
    expect(saidOf(content)).toEqual([
      [
        '2 cats whose numbers are not known go to ',
        'I give away 2 cats whose numbers are not known and the 5000 sats they sit on to bc1qalien.',
      ],
    ]);
  });
});

describe('what a coin carries', () => {
  const inscriptionIds = Array.from(
    { length: 12 },
    (_, position) => `${(position + 1).toString(16).padStart(64, '0')}i0`
  );

  it('is every asset by its name, also of a kind the card only counts', () => {
    const assets = { ...assetDetails.inscription, inscriptionIds };
    const carried = assetsCarried({ state: 'assets', assets });
    expect(carried.isComplete).toBe(true);
    expect(carried.assets.map(({ fullName }) => fullName)).toEqual(
      inscriptionIds.map(id => expect.stringContaining(id))
    );
  });

  it('is complete with one entry for more rare sats than the scan lists', () => {
    const [first] = assetDetails.rareSat.rareSats;
    const rareSats = Array.from({ length: 1_000 }, (_, offset) => ({
      ...first,
      offset,
      sat: `${offset}`,
    }));
    const assets = { ...assetDetails.inscription, rareSats, moreRareSats: true };
    const carried = assetsCarried({ state: 'assets', assets });
    expect(carried.isComplete).toBe(true);
    expect(carried.assets.map(({ name }) => name).map(plainSpaces)).toEqual([
      'Inscription abababab…abababi0',
      'more than 1 000 rare sats',
    ]);
    expect(carried.assets[1].asset).toEqual({ kind: 'sat', offset: null });
    const partly = assetsCarried({ state: 'assets', assets: { ...assets, incomplete: true } });
    expect(partly).toEqual({ assets: carried.assets, isComplete: false });
    expect(carried.assets.map(({ name }) => name)).not.toContain(unknownAsset);
  });
});
