import { usableFeeRate } from '@app/components/bitcoin-custom-fee/custom-fee-rate';
import type { BitcoinFeeRatesData } from '@app/query/bitcoin/fees/bitcoin-fee-rates.hooks';

/** What a person chose for the fee of a send: an option of the network, or a typed rate. */
export type FeeChoice = { option: 'low' | 'standard' | 'high' } | { typed: number };

/**
 * The fee rate of a choice at the network's present rates. An option has the
 * network's rate; a typed rate stays as it is. Null for a typed rate above its
 * bound, which counts as not chosen.
 */
export function rateOfChoice(choice: FeeChoice, rates: BitcoinFeeRatesData): number | null {
  return 'option' in choice
    ? rates[choice.option].rate
    : usableFeeRate(String(choice.typed), rates.high.rate);
}
