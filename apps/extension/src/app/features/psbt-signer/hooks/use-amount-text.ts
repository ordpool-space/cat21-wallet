import { formatFiatAmount, formatSatAmount, formatSatsWithFiat } from 'ordpool-sdk/core';

import type { Money } from '@leather.io/models';

import { fiatRateOf } from '@app/features/cat21-confirmation/cat21-cost-line.model';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';

import { useSigningNetwork } from './use-signing-network';

/** The sats of an amount in bitcoin, every digit of them. */
export function satsOf({ amount }: Money): bigint {
  return BigInt(amount.toFixed(0));
}

/** The price for a value in dollars, when one is known. Coins of a public test network have none. */
function useFiatRate() {
  const { mode } = useSigningNetwork();
  const marketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const hasValue = mode !== 'testnet' && mode !== 'signet';
  return hasValue ? fiatRateOf(marketData?.price ?? null) : null;
}

/**
 * An amount as a request to sign and a send name it, on a line of its own or in a sentence: in
 * sats or in bitcoin by its size, which the SDK decides, with its value in dollars when there is
 * one.
 */
export function useAmountText() {
  const fiat = useFiatRate();
  return (sats: bigint) =>
    fiat ? formatSatsWithFiat(sats, fiat.rate, fiat) : formatSatAmount(sats);
}

/** The value in dollars alone, for a line of its own. Empty when there is none. */
export function useValueText() {
  const fiat = useFiatRate();
  return (sats: bigint) => (fiat && formatFiatAmount(sats, fiat.rate, fiat)) ?? '';
}
