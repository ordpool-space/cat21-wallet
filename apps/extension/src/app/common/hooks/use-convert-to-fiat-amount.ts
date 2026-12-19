import { useCallback } from 'react';

import type { CryptoCurrency, Money } from '@leather.io/models';
import { baseCurrencyAmountInQuote } from '@leather.io/utils';

import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';

export function useConvertCryptoCurrencyToFiatAmount(currency: CryptoCurrency) {
  // TODO: unsafe type assumption
  const cryptoCurrencyMarketData = useCryptoCurrencyMarketDataMeanAverage(
    currency as 'BTC' | 'STX'
  );

  /* HACK -- Cat21: null when no price is known. Upstream:
  return useCallback(
    (value: Money) => baseCurrencyAmountInQuote(value, cryptoCurrencyMarketData),
    [cryptoCurrencyMarketData]
  );
  */
  return useCallback(
    (value: Money): Money | null =>
      cryptoCurrencyMarketData ? baseCurrencyAmountInQuote(value, cryptoCurrencyMarketData) : null,
    [cryptoCurrencyMarketData]
  );
}
