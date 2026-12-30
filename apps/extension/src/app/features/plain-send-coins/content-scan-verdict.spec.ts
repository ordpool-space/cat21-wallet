import { type OutputAnswers, mainnetIndexes, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { classifyOutpoint, contentScanVerdictOf, parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { ordAnswers } from './plain-send-coins.fixtures';

/**
 * `contentScanVerdictOf` is the funding guard's decision boundary, the rule the
 * wallet's port applies (`classifyOutpointAt`): it maps an ord classification
 * to a `{ verdict, assets }` classification / REJECT. In
 * autonomous (Path 3) mode the verdict decides whether an asset-bearing or
 * unclassifiable coin can be auto-spent for fees with no prompt; the assets are
 * what let the manual notice name WHICH asset. So every branch is money-path.
 * The regtest e2e proves the clean/has-assets paths end to end but always
 * against a fully-indexed ord, so the reject-on-unindexed branch (the one that
 * stops a lagging / reorged ord from reading an asset coin as clean) has no
 * on-chain coverage. These pin it.
 */
type OrdClassification = Parameters<typeof contentScanVerdictOf>[0];
function classification(over: Partial<OrdClassification> = {}): OrdClassification {
  // Defaults to a fully-indexed, empty (clean) coin.
  return {
    outpoint: 'abc:0',
    indexed: true,
    spent: false,
    clean: true,
    rarityChecked: true,
    networkChecked: true,
    inscriptionIds: [],
    runes: null,
    catIds: [],
    cats: [],
    catSat: null,
    rareSat: null,
    rareSats: [],
    moreRareSats: false,
    ...over,
  };
}

describe('contentScanVerdictOf, the rule of the port', () => {
  it('never reads an unindexed output as clean, even when its classification says clean', () => {
    // Defensive: a classification with {indexed:false, clean:true} (a lagging
    // index whose empty answer looks clean) is no answer, so the port rejects
    // it instead of passing it as clean.
    expect(() => contentScanVerdictOf(classification({ indexed: false, clean: true }))).toThrow(
      /has not indexed/
    );
  });

  it('never reads a coin whose network was not checked as clean, even when it says clean', () => {
    // An answer without an address cannot be placed on a network: unknown.
    expect(() =>
      contentScanVerdictOf(classification({ networkChecked: false, clean: true }))
    ).toThrow(/gave no address/);
  });

  it('rejects an unindexed output (ord "no answer" is not clean)', () => {
    // An empty answer from an index that has not caught up is no answer: the
    // rule rejects it instead of reading it as has-assets or clean.
    expect(() => contentScanVerdictOf(classification({ indexed: false, clean: false }))).toThrow(
      /has not indexed/
    );
  });

  it('names what a partly indexed output carries and marks the rest unknown (incomplete)', () => {
    // An ord without a rune index (`runes: null`) is not indexed for this
    // output, yet named an inscription: the coin is has-assets, never clean,
    // and `incomplete` keeps it from counting as named (the SDK's scanner rule).
    const inscriptionId = 'dead'.repeat(16) + 'i0';
    const verdict = contentScanVerdictOf(
      classification({ indexed: false, clean: false, inscriptionIds: [inscriptionId] })
    );
    expect(verdict).toMatchObject({
      verdict: 'has-assets',
      assets: { inscriptionIds: [inscriptionId], incomplete: true, moreRareSats: false },
    });
  });

  it('rejects an indexed output whose rare-sat check was skipped and that showed nothing else', () => {
    // A skipped check is an unknown rarity, not a common one: the content is
    // unknown, as the SDK's scanner answers it (scan-failed).
    expect(() =>
      contentScanVerdictOf(classification({ indexed: true, clean: false, rarityChecked: false }))
    ).toThrow(/its rare sats are unknown/);
  });

  it('classifies an indexed coin carrying no assets as clean', () => {
    expect(contentScanVerdictOf(classification({ clean: true }))).toEqual({ verdict: 'clean' });
  });

  it('classifies a dirty coin as has-assets AND NAMES each asset (id / rune name / cat / rare sat)', () => {
    // The notice renders from these names, so a count would lose the property.
    // `runeNames` are the KEYS of ord's runes map (ord's spelling, spacers).
    const rareSat = { sat: '1000000', block: 5, rarity: 'uncommon' as const };
    const rareSats = [{ sat: '1000000', offset: 0, block: 5, kind: 'uncommon' as const }];
    expect(
      contentScanVerdictOf(
        classification({
          clean: false,
          inscriptionIds: ['dead'.repeat(16) + 'i0'],
          // ord's balance object, as /output/<outpoint> serialises it.
          runes: { 'UNCOMMON•GOODS': { amount: 100_050, divisibility: 2, symbol: '⧉' } },
          catIds: [parseCatId('cafe'.repeat(16))],
          cats: [{ catId: parseCatId('cafe'.repeat(16)), number: 2121, sat: 1_234_567_890 }],
          catSat: 1_234_567_890,
          rareSat,
          rareSats,
        })
      )
    ).toEqual({
      verdict: 'has-assets',
      assets: {
        inscriptionIds: ['dead'.repeat(16) + 'i0'],
        runeNames: ['UNCOMMON•GOODS'],
        catIds: [parseCatId('cafe'.repeat(16))],
        cats: [{ catId: parseCatId('cafe'.repeat(16)), number: 2121, sat: 1_234_567_890 }],
        catSat: 1_234_567_890,
        rareSat,
        // The balances ride along, so the card and the notice show the amount.
        runeBalances: { 'UNCOMMON•GOODS': { amount: '100050', divisibility: 2, symbol: '⧉' } },
        // Every rare sat on the coin, one line each on the card.
        rareSats,
        incomplete: false,
        moreRareSats: false,
      },
    });
  });

  it('carries each cat with its number, so the notice can say "Cat #N"', () => {
    // The SDK's classifyOutpoint looks the numbers up; this mapping is the only
    // way they reach the funding notice. A number the lookup could not resolve
    // travels as null, and the notice then names the cat by its id.
    const resolved = { catId: parseCatId('cafe'.repeat(16)), number: 2121, sat: null };
    const unresolved = { catId: parseCatId('beef'.repeat(16)), number: null, sat: null };
    const result = contentScanVerdictOf(
      classification({
        clean: false,
        catIds: [resolved.catId, unresolved.catId],
        cats: [resolved, unresolved],
      })
    );
    expect(result).toMatchObject({ assets: { cats: [resolved, unresolved] } });
  });
});

describe('a coin with more rare sats than the scan lists, from the answers of both indexes', () => {
  const outpoint = `${'7'.repeat(64)}:0`;
  const { ord, cat21Ord } = ordAnswers.manyRareSats;

  async function scanned(answers: OutputAnswers) {
    const fetch = ordOutputFetch({ [outpoint]: answers });
    const verdict = contentScanVerdictOf(
      await classifyOutpoint(outpoint, { ...mainnetIndexes, fetch })
    );
    if (typeof verdict === 'string' || !verdict.assets) throw new Error('nothing was found');
    const { incomplete, moreRareSats, rareSats } = verdict.assets;
    return { incomplete, moreRareSats, listed: rareSats.length };
  }

  it.each<[string, OutputAnswers, boolean]>([
    ['both answered in full', { ord, cat21Ord }, false],
    ['ord has not indexed it', { ord: { ...ord, indexed: false }, cat21Ord }, true],
    ['ord has no rune index', { ord: { ...ord, runes: null }, cat21Ord }, true],
    ['ord has no inscription index', { ord: { ...ord, inscriptions: null }, cat21Ord }, true],
    ['cat21-ord has not indexed it', { ord, cat21Ord: { ...cat21Ord, indexed: false } }, true],
    ['cat21-ord gave no sat ranges', { ord, cat21Ord: { ...cat21Ord, sat_ranges: [] } }, true],
  ])('is read in full only when each part was: %s', async (_, answers, incomplete) => {
    expect(await scanned(answers)).toEqual({ incomplete, moreRareSats: true, listed: 1_000 });
  });
});
