import type { OutputAnswers } from '@tests/unit/ord-output-fetch';
import { type UtxoAssetDetail, type UtxoClassification, parseCatId } from 'ordpool-sdk/core';

import type { OwnedUtxo } from '@leather.io/models';

/**
 * Coins and scan answers for the plain-send specs. The answers have the shape
 * `classifyOutpointAt` returns (the SDK's `contentScanVerdictOf`, its detail
 * `assetDetailOfClassification`), one per asset class the scan names.
 */

/** A native-segwit (payment) and a taproot (ordinals) address. */
export const paymentAddress = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
export const taprootAddress = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297';

const noAssets: UtxoAssetDetail = {
  inscriptionIds: [],
  runeNames: [],
  catIds: [],
  cats: [],
  catSat: null,
  rareSat: null,
  runeBalances: null,
  rareSats: [],
  incomplete: false,
  moreRareSats: false,
};

/** An ord inscription id, `<txid>i<index>`. */
const inscriptionId = 'ababababababababababababababababababababababababababababababababi0';
const catId = parseCatId('cd'.repeat(32));

/** One detail per asset class, each naming exactly that asset. */
export const assetDetails = {
  inscription: { ...noAssets, inscriptionIds: [inscriptionId] },
  rune: {
    ...noAssets,
    runeNames: ['UNCOMMON•GOODS'],
    runeBalances: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: '⧉' } },
  },
  rareSat: {
    ...noAssets,
    rareSat: { sat: '1953125000000000', block: 390625, rarity: 'uncommon' },
    // The scan lists every rare sat, the rarest (`rareSat`) among them.
    rareSats: [{ sat: '1953125000000000', offset: 0, block: 390625, kind: 'uncommon' }],
  },
  cat: {
    ...noAssets,
    catIds: [catId],
    cats: [{ catId: catId, number: 7, sat: 1234 }],
    catSat: 1234,
  },
} satisfies Record<string, UtxoAssetDetail>;

type AssetClass = keyof typeof assetDetails;
export const assetClasses: AssetClass[] = ['inscription', 'rune', 'rareSat', 'cat'];

export function coin(txidChar: string, address: string, value: number): OwnedUtxo {
  return {
    txid: txidChar.repeat(64),
    vout: 0,
    value,
    address,
    path: "m/84'/0'/0'/0/0",
    keyOrigin: '',
    height: 800_000,
  };
}

export const cleanScan: UtxoClassification = { verdict: 'clean', assets: noAssets };

export function hasAssets(assets: UtxoAssetDetail): UtxoClassification {
  return { verdict: 'has-assets', assets };
}

/** A detail that names nothing. */
export const unnamedAssetDetail = noAssets;

/** `has-assets` whose detail names nothing: the SDK counts it as unknown content. */
export const unnamedAssets: UtxoClassification = { verdict: 'has-assets', assets: noAssets };

/** A regtest address: the scan checks each answer's address against its network. */
const regtestAddress = 'bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080';

/**
 * A 3D palindrome (digits 5, 0 and 1) in block 10, which starts at sat
 * 50,000,000,000 (10 × 5,000,000,000 while the subsidy is 50 BTC). Block 10 is
 * not a palindrome height, so the sat is no paliblock, and it is no block start.
 */
export const palindromeSat = '50100000105';

/** Both indexes' answer for one coin over `ranges` at `address`, with nothing else on it. */
function plainAnswer(address: string, ranges: [number, number][]): OutputAnswers {
  return {
    ord: { address, indexed: true, inscriptions: [], runes: {}, sat_ranges: ranges },
    cat21Ord: { address, indexed: true, cats: [], runes: null, sat_ranges: ranges },
  };
}

/**
 * `/output` answers of both indexes for one coin, as the real scan
 * (`classifyOutpointAt`) reads them over `ordOutputFetch`. The ranges hold no
 * rare sat but the ones named, the palindromes the mainnet scan always counts
 * included.
 *
 * - `inscribedWithoutRuneIndex`: the full ord names an inscription but sends
 *   `runes: null` (an ord without a rune index), so the rest of the coin is
 *   unknown: a partial scan (`incomplete`).
 * - `twoRareSats`: a coin over the first sats of blocks 1 and 2, two uncommon
 *   sats (block n starts at sat n × 5,000,000,000 while the subsidy is 50 BTC).
 * - `palindromeMainnet`, `palindromeRegtest`: a coin over `palindromeSat`, at
 *   a mainnet or a regtest address.
 * - `palindromeRegtestAt10000`: a regtest coin with `palindromeSat` at offset
 *   10 000.
 * - `withoutAddress`: nothing on the coin, but neither answer names its
 *   address, so its network cannot be told.
 */
export const ordAnswers = {
  inscribedWithoutRuneIndex: {
    ord: {
      address: paymentAddress,
      indexed: true,
      inscriptions: [inscriptionId],
      runes: null,
      sat_ranges: [[5_000_000_100, 5_000_000_103]],
    },
    cat21Ord: {
      address: paymentAddress,
      indexed: true,
      cats: [],
      runes: null,
      sat_ranges: [[5_000_000_100, 5_000_000_103]],
    },
  },
  twoRareSats: plainAnswer(paymentAddress, [
    [5_000_000_000, 5_000_000_001],
    [10_000_000_000, 10_000_000_001],
  ]),
  // The first sats of 1 001 blocks, one more than the scan lists, and 3 999 plain ones.
  manyRareSats: plainAnswer(paymentAddress, [
    ...Array.from({ length: 1_001 }, (_, index): [number, number] => [
      (index + 1) * 5_000_000_000,
      (index + 1) * 5_000_000_000 + 1,
    ]),
    [50_100_010_000, 50_100_013_999],
  ]),
  palindromeMainnet: plainAnswer(paymentAddress, [[50_100_000_105, 50_100_000_108]]),
  withoutAddress: {
    ord: {
      indexed: true,
      inscriptions: [],
      runes: {},
      sat_ranges: [[5_000_000_100, 5_000_000_103]],
    },
    cat21Ord: {
      indexed: true,
      cats: [],
      runes: null,
      sat_ranges: [[5_000_000_100, 5_000_000_103]],
    },
  },
  palindromeRegtest: plainAnswer(regtestAddress, [[50_100_000_105, 50_100_000_108]]),
  // 10 000 plain sats of block 10 (no palindrome among them), then `palindromeSat`.
  palindromeRegtestAt10000: plainAnswer(regtestAddress, [
    [50_100_010_000, 50_100_020_000],
    [50_100_000_105, 50_100_000_108],
  ]),
} satisfies Record<string, OutputAnswers>;

/** The sats `ordAnswers.twoRareSats` carries, in coin order. */
export const twoRareSatNumbers = ['5000000000', '10000000000'];
