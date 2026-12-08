import { useCallback } from 'react';

import { determineUtxosForSpend, determineUtxosForSpendAll } from '@leather.io/bitcoin';
/* HACK -- Cat21: the fiat value comes from `fiatValueOf`. Upstream:
import { baseCurrencyAmountInQuote } from '@leather.io/utils';
*/
import type { MarketData, Money } from '@leather.io/models';

import type { TransferRecipient } from '@shared/models/form.model';

/* HACK -- Cat21: Upstream:
import { formatCurrency } from '@app/common/currency-formatter';
*/
import { fiatValueOf, formatFiat } from '@app/common/fiat-value';
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';

export const MAX_FEE_RATE_MULTIPLIER = 50;

/* HACK -- Cat21: the fee's fiat value as text, empty when no price is known. */
function customFeeFiat(fee: Money, marketData: MarketData | null) {
  const fiat = formatFiat(fiatValueOf(fee, marketData));
  return fiat ? `~ ${fiat}` : '';
}

interface UseBitcoinCustomFeeArgs {
  isSendingMax: boolean;
  recipients: TransferRecipient[];
}

/**
 * TODO: refactor this bit
 * This hook uses utxos that are not necessarily present in the transaction
 */
export function useBitcoinCustomFee({ isSendingMax, recipients }: UseBitcoinCustomFeeArgs) {
  const { utxos } = useCurrentUtxos();
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');

  return useCallback(
    (feeRate: number) => {
      if (!feeRate || !utxos.available.length) return { fee: 0, fiatFeeValue: '' };

      const determineUtxosArgs = {
        recipients,
        utxos: utxos.available,
        feeRate,
      };
      const { fee } = isSendingMax
        ? determineUtxosForSpendAll(determineUtxosArgs)
        : determineUtxosForSpend(determineUtxosArgs);

      return {
        fee: fee.amount.toNumber(),
        /* HACK -- Cat21: empty when no price is known. Upstream:
        fiatFeeValue: `~ ${formatCurrency(baseCurrencyAmountInQuote(fee, btcMarketData))}`,
        */
        fiatFeeValue: customFeeFiat(fee, btcMarketData),
      };
    },
    [utxos, isSendingMax, recipients, btcMarketData]
  );
}
