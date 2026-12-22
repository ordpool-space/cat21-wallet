import type { UtxoTotals } from './utxos.types';
import { filterOutMatchesAnyUtxoId, sumUtxoValues } from './utxos.utils';

/** What an account's coins are worth, by what may be done with them. */
export interface CoinSats {
  /** The `available` bucket: what the wallet spends without asking. */
  spendableSats: number;
  /** Held back because a cat sits on the coin. */
  protectedSats: number;
  /** Held back because the cat probe could not check the coin. */
  uncheckedSats: number;
  /** Why coins could not be checked, each cause once; empty when all were. */
  uncheckedCauses: string[];
}

/**
 * Sums the coin buckets so that every coin counts in one number at most: the
 * `protected` bucket holds the unchecked coins as well, so they are taken out
 * of `protectedSats`. A held-back coin that a pending transaction already
 * spends, or that is below the dust threshold, counts nowhere, as it would not
 * be available without a cat on it either.
 */
export function coinSats(
  totals: Pick<UtxoTotals, 'available' | 'protected' | 'unchecked' | 'outbound' | 'dust'>
): CoinSats {
  const uncheckedCoins = totals.unchecked.map(({ utxo }) => utxo);
  return {
    spendableSats: sumUtxoValues(totals.available).toNumber(),
    protectedSats: sumUtxoValues(
      totals.protected.filter(
        filterOutMatchesAnyUtxoId([...uncheckedCoins, ...totals.outbound, ...totals.dust])
      )
    ).toNumber(),
    uncheckedSats: sumUtxoValues(uncheckedCoins).toNumber(),
    uncheckedCauses: [...new Set(totals.unchecked.map(({ cause }) => cause))],
  };
}
