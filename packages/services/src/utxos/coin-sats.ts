import type { OwnedUtxo } from '@leather.io/models';

import { paysSameScript } from './pays-same-script';
import type { UtxoTotals } from './utxos.types';
import { filterOutMatchesAnyUtxoId, sumUtxoValues } from './utxos.utils';

/** What the coins at one address are worth, by what may be done with them. */
export interface CoinSats {
  /** The `available` bucket. It says nothing about inscriptions, runes or rare sats. */
  spendableSats: number;
  /** The `available` bucket at every other address of the account, which its signer cannot spend. */
  otherAddressSats: number;
  /** Held back because a cat sits on the coin. */
  protectedSats: number;
  /** Held back because the cat probe could not check the coin. */
  uncheckedSats: number;
  /** Why coins could not be checked, each cause once; empty when all were. */
  uncheckedCauses: string[];
}

/**
 * Sums the coin buckets at `address`: the account's scan also finds coins at
 * its other addresses, which a signer for `address` cannot spend; the free
 * ones among them are `otherAddressSats`. Every coin counts in one number at most: the
 * `protected` bucket holds the unchecked coins as well, so they are taken out
 * of `protectedSats`. A held-back coin that a pending transaction already
 * spends, or that is below the dust threshold, counts nowhere, as it would not
 * be available without a cat on it either.
 */
export function coinSats(
  totals: Pick<UtxoTotals, 'available' | 'protected' | 'unchecked' | 'outbound' | 'dust'>,
  address: string
): CoinSats {
  function isHere(utxo: OwnedUtxo) {
    return paysSameScript(utxo.address, address);
  }
  const unchecked = totals.unchecked.filter(({ utxo }) => isHere(utxo));
  const uncheckedCoins = unchecked.map(({ utxo }) => utxo);
  function isElsewhere(utxo: OwnedUtxo) {
    return !isHere(utxo);
  }
  return {
    otherAddressSats: sumUtxoValues(totals.available.filter(isElsewhere)).toNumber(),
    spendableSats: sumUtxoValues(totals.available.filter(isHere)).toNumber(),
    protectedSats: sumUtxoValues(
      totals.protected
        .filter(isHere)
        .filter(filterOutMatchesAnyUtxoId([...uncheckedCoins, ...totals.outbound, ...totals.dust]))
    ).toNumber(),
    uncheckedSats: sumUtxoValues(uncheckedCoins).toNumber(),
    uncheckedCauses: [...new Set(unchecked.map(({ cause }) => cause))],
  };
}
