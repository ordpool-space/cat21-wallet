import { type UtxoClassification, parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import type { HeldAs } from '@shared/cat21/spent-outpoints';

import { coinSats } from './coin-sats';

const NOTHING = {
  inscriptionIds: [],
  runeNames: [],
  catIds: [],
  cats: [],
  catSat: null,
  rareSat: null,
  rareSats: [],
  moreRareSats: false,
  incomplete: false,
  runeBalances: null,
};
const WITH_CAT: UtxoClassification = {
  verdict: 'has-assets',
  assets: { ...NOTHING, catIds: [parseCatId('cc'.repeat(32))] },
};
const WITH_INSCRIPTION: UtxoClassification = {
  verdict: 'has-assets',
  assets: { ...NOTHING, inscriptionIds: [`${'dd'.repeat(32)}i0`] },
};

const WITH_RUNE: UtxoClassification = {
  verdict: 'has-assets',
  assets: { ...NOTHING, runeNames: ['UNCOMMON•GOODS'] },
};
const WITH_RARE_SAT: UtxoClassification = {
  verdict: 'has-assets',
  assets: { ...NOTHING, rareSat: { sat: '5000000000', block: 1, rarity: 'uncommon' } },
};

type Content = UtxoClassification | 'unread';
type Use = HeldAs | 'freed' | null;
type Amount = 'spendableSats' | 'protectedSats' | 'uncheckedSats' | 'heldSats';

function coin(at: number, value: number) {
  return { txid: at.toString(16).padStart(64, '0'), vout: at, value };
}

/** The amounts of coins given as value, content and use. */
function sum(all: [number, Content, Use][]) {
  const coins = all.map(([value], at) => coin(at, value));
  const outpoints = coins.map(({ txid, vout }) => `${txid}:${vout}`);
  const held = new Map<string, HeldAs>();
  const freed = new Set<string>();
  all.forEach(([, , use], at) => {
    if (use === 'freed') freed.add(outpoints[at]);
    else if (use !== null) held.set(outpoints[at], use);
  });
  return coinSats(coins, {
    classify(outpoint) {
      const content = all[outpoints.indexOf(outpoint)][1];
      return content === 'unread'
        ? Promise.reject(new Error(`HTTP 503 for ${outpoint}`))
        : Promise.resolve(content);
    },
    touched: { held, freed },
    causeOf: () => 'not read',
  });
}

const table: [Content, Use, Amount][] = [
  ['clean', null, 'spendableSats'],
  ['clean', 'sent', 'heldSats'],
  ['clean', 'unclear', 'heldSats'],
  ['clean', 'soon-free', 'heldSats'],
  ['clean', 'freed', 'heldSats'],
  [WITH_CAT, null, 'protectedSats'],
  [WITH_CAT, 'sent', 'protectedSats'],
  [WITH_CAT, 'freed', 'protectedSats'],
  [WITH_INSCRIPTION, null, 'protectedSats'],
  [WITH_INSCRIPTION, 'unclear', 'protectedSats'],
  [WITH_RUNE, null, 'protectedSats'],
  [WITH_RUNE, 'sent', 'protectedSats'],
  [WITH_RARE_SAT, null, 'protectedSats'],
  [WITH_RARE_SAT, 'freed', 'protectedSats'],
  ['has-assets', null, 'protectedSats'],
  ['unread', null, 'uncheckedSats'],
  ['unread', 'sent', 'uncheckedSats'],
  ['unread', 'freed', 'uncheckedSats'],
];

function amountsOf({ sats }: Awaited<ReturnType<typeof sum>>): Record<Amount, number> {
  const { uncheckedCauses: _causes, ...amounts } = sats;
  return amounts;
}

describe('coinSats', () => {
  it.each(table)('a coin with %j, use %s, counts in %s alone', async (content, use, amount) => {
    const none = { spendableSats: 0, protectedSats: 0, uncheckedSats: 0, heldSats: 0 };
    expect(amountsOf(await sum([[700, content, use]]))).toEqual({ ...none, [amount]: 700 });
  });

  it('the four amounts together are all coins, each once', async () => {
    // Powers of two: a coin that is missing or counted twice changes the total.
    const all = table.map(([content, use], at): [number, Content, Use] => [2 ** at, content, use]);
    const amounts = amountsOf(await sum(all));
    const total = Object.values(amounts).reduce((one, other) => one + other, 0);
    expect(total).toBe(2 ** table.length - 1);
  });

  it('names each cause once, and none when every coin was read', async () => {
    const twice = await sum([
      [1, 'unread', null],
      [2, 'unread', 'sent'],
    ]);
    expect(twice.sats.uncheckedCauses).toEqual(['not read']);
    expect((await sum([[1, 'clean', null]])).sats.uncheckedCauses).toEqual([]);
  });

  it('tells how the coins of heldSats are held, and nothing about the others', async () => {
    expect(
      await sum([
        [1, 'clean', 'unclear'],
        [2, WITH_CAT, 'sent'],
        [4, WITH_CAT, 'freed'],
      ])
    ).toMatchObject({ heldAs: ['unclear'], hasFreed: false });
    expect(await sum([[1, 'clean', 'freed']])).toMatchObject({ heldAs: [], hasFreed: true });
  });
});
