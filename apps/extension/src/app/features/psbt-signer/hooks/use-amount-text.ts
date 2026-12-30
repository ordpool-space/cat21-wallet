import { formatSatAmount, formatSatsWithFiat } from 'ordpool-sdk/core';

import type { Money } from '@leather.io/models';

import { fiatRateOf } from '@app/features/cat21-confirmation/cat21-cost-line.model';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';

import { useSigningNetwork } from './use-signing-network';

/** The sats of an amount in bitcoin, every digit of them. */
export function satsOf({ amount }: Money): bigint {
  return BigInt(amount.toFixed(0));
}

/**
 * An amount as this window names it, on a line of its own or in a sentence: in sats or in
 * bitcoin by its size, which the SDK decides, with its value in dollars when a price is known.
 * Coins of a public test network have no value.
 */
export function useAmountText() {
  const { mode } = useSigningNetwork();
  const marketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const hasValue = mode !== 'testnet' && mode !== 'signet';
  const fiat = hasValue ? fiatRateOf(marketData?.price ?? null) : null;
  return (sats: bigint) =>
    fiat ? formatSatsWithFiat(sats, fiat.rate, fiat) : formatSatAmount(sats);
}
