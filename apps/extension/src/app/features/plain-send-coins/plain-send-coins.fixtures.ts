import { type UtxoAssetDetail, type UtxoClassification, parseCatId } from 'ordpool-sdk/core';

import type { OwnedUtxo } from '@leather.io/models';

/**
 * Coins and scan answers for the plain-send specs. The answers have the shape
 * `classifyOutpointAt` returns (`classifyOutpointVerdict` over the SDK's
 * `assetDetailOfClassification`), one per asset class the scan names.
 */

/** A native-segwit (payment) and a taproot (ordinals) address. */
export const PAYMENT_ADDRESS = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
export const TAPROOT_ADDRESS = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297';

const NO_ASSETS: UtxoAssetDetail = {
  inscriptionIds: [],
  runeNames: [],
  catIds: [],
  cats: [],
  catSat: null,
  rareSat: null,
  runeBalances: null,
};

/** An ord inscription id, `<txid>i<index>`. */
const INSCRIPTION_ID = 'ababababababababababababababababababababababababababababababababi0';
const CAT_ID = parseCatId('cd'.repeat(32));

/** One detail per asset class, each naming exactly that asset. */
export const ASSET_DETAILS = {
  inscription: { ...NO_ASSETS, inscriptionIds: [INSCRIPTION_ID] },
  rune: {
    ...NO_ASSETS,
    runeNames: ['UNCOMMON•GOODS'],
    runeBalances: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: '⧉' } },
  },
  rareSat: {
    ...NO_ASSETS,
    rareSat: { sat: '1953125000000000', block: 390625, rarity: 'uncommon' },
  },
  cat: { ...NO_ASSETS, catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: 7 }], catSat: 1234 },
} satisfies Record<string, UtxoAssetDetail>;

type AssetClass = keyof typeof ASSET_DETAILS;
export const ASSET_CLASSES: AssetClass[] = ['inscription', 'rune', 'rareSat', 'cat'];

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

export const CLEAN: UtxoClassification = { verdict: 'clean', assets: NO_ASSETS };

export function hasAssets(assets: UtxoAssetDetail): UtxoClassification {
  return { verdict: 'has-assets', assets };
}

/** `has-assets` whose detail names nothing: the SDK counts it as unknown content. */
export const UNNAMED_ASSETS: UtxoClassification = { verdict: 'has-assets', assets: NO_ASSETS };
