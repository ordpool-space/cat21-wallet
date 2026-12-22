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
/* HACK -- Cat21: the plain send's one source of coins. Upstream:
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
*/
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';

/* HACK -- Cat21: the bound stands with the rule for a typed rate. Upstream:
export const MAX_FEE_RATE_MULTIPLIER = 50;
*/
export { MAX_FEE_RATE_MULTIPLIER } from '../custom-fee-rate';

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
  /* HACK -- Cat21: the fee is priced over the coins a plain send may spend. Upstream:
  const { utxos } = useCurrentUtxos();
  */
  const { spendable, status } = usePlainSendCoins();
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');

  return useCallback(
    (feeRate: number) => {
      /* HACK -- Cat21: Upstream:
      if (!feeRate || !utxos.available.length) return { fee: 0, fiatFeeValue: '' };

      const determineUtxosArgs = {
        recipients,
        utxos: utxos.available,
        feeRate,
      };
      */
      /* HACK -- Cat21: no fee while the coins are checked or none may be
         spent: the fee is not known then (null), never shown as 0. */
      if (!feeRate) return { fee: 0, fiatFeeValue: '' };
      if (status !== 'ready' || !spendable.length) return null;

      const determineUtxosArgs = {
        recipients,
        utxos: spendable,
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
    /* HACK -- Cat21: Upstream:
    [utxos, isSendingMax, recipients, btcMarketData]
    */
    [spendable, status, isSendingMax, recipients, btcMarketData]
  );
}
