import type { OutpointClassification } from 'ordpool-sdk/core';

/** What the indexes say about the sats of a coin, as `classifyOutpoint` answers it. */
export type SatsOfCoin = Pick<
  OutpointClassification,
  'outpoint' | 'indexed' | 'rarityChecked' | 'rareSats' | 'moreRareSats'
>;

/**
 * Throws unless the indexes read the coin's sats and found common ones only,
 * naming the rare ones: what a chain helper says of an ordinary coin it hands out.
 */
export function assertCommonSatsOnly(coin: SatsOfCoin): void {
  if (!coin.indexed || !coin.rarityChecked) {
    throw new Error(`The indexes did not read the sats of the test coin ${coin.outpoint}.`);
  }
  if (coin.rareSats.length === 0 && !coin.moreRareSats) return;
  const rare = coin.rareSats.map(
    ({ kind, sat, block, offset }) => `${kind} sat ${sat} from block ${block} at offset ${offset}`
  );
  if (coin.moreRareSats) rare.push('more than the scan lists');
  throw new Error(
    `The test coin ${coin.outpoint} has to hold common sats only, but carries: ${rare.join(', ')}.`
  );
}
