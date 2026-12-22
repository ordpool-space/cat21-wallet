import { useMemo } from 'react';

// HACK -- Cat21: `OwnedUtxo` types the coins the options are priced over.
import {
  type BitcoinTransactionFeeQuote,
  BtcFeeType,
  type Money,
  type OwnedUtxo,
  btcTxTimeMap,
} from '@leather.io/models';
import type { AccountRequest } from '@leather.io/services';

/* HACK -- Cat21: the fiat value comes from `fiatValueOf`. Upstream:
import { baseCurrencyAmountInQuote } from '@leather.io/utils';
*/

import { formatCurrency } from '@app/common/currency-formatter';
import { fiatValueOf, formatFiat } from '@app/common/fiat-value';
/* HACK -- Cat21: the options are priced over the plain send's coins. Upstream:
import { useBitcoinTransactionFees } from '@app/query/bitcoin/fees/bitcoin-transaction-fees.hooks';
*/
import { usePlainSendFeeQuotes } from '@app/features/plain-send-coins/plain-send-fees';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';

import { FeesListItem } from './bitcoin-fees-list';

/* HACK -- Cat21: a quote the coins do not cover is null, and has no item. Upstream:
function mapFeeQuoteToListItem(
  quote: BitcoinTransactionFeeQuote,
  label: BtcFeeType,
  time: string,
  getFiatFeeValue: (fee: Money) => string
): FeesListItem | null {
  return {
*/
function mapFeeQuoteToListItem(
  quote: BitcoinTransactionFeeQuote | null,
  label: BtcFeeType,
  time: string,
  getFiatFeeValue: (fee: Money) => string
): FeesListItem | null {
  if (quote == null) return null;
  return {
    label,
    value: quote.value.amount.toNumber(),
    btcValue: formatCurrency(quote.value, { preset: 'pad-decimals' }),
    time,
    fiatValue: getFiatFeeValue(quote.value),
    feeRate: quote.rate,
  };
}

interface UseBitcoinFeesListArgs {
  account: AccountRequest;
  amount: Money;
  isSendingMax?: boolean;
  recipient: string;
  /* HACK -- Cat21: the plain send's spendable coins, which every option is
     priced over (`usePlainSendFeeQuotes`). Required: an option priced over
     other coins shows a fee the send does not pay. */
  utxos: OwnedUtxo[];
}

/* HACK -- Cat21: `account` stays in the signature for the callers; the
   options come from the plain send's coins. Upstream:
export function useBitcoinFeesList({
  account,
  amount,
  isSendingMax,
  recipient,
}: UseBitcoinFeesListArgs) {
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const { data: feeRates, isLoading } = useBitcoinTransactionFees({
    account,
    recipients: [{ address: recipient, amount }],
    isMaxSpend: isSendingMax,
  });
*/
export function useBitcoinFeesList({
  amount,
  isSendingMax,
  recipient,
  utxos,
}: UseBitcoinFeesListArgs) {
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const { quotes, error, isLoading, highRate, areRatesUnknown } = usePlainSendFeeQuotes({
    recipients: [{ address: recipient, amount }],
    utxos,
    isSendingMax: isSendingMax ?? false,
    /* HACK -- Cat21: its screens price a send that is being made, so the
       rates are wanted. */
    enabled: true,
  });

  const feesList: FeesListItem[] = useMemo(() => {
    /* HACK -- Cat21: empty when no price is known. Upstream:
    function getFiatFeeValue(fee: Money) {
      return `~ ${formatCurrency(baseCurrencyAmountInQuote(fee, btcMarketData))}`;
    }
    */
    function getFiatFeeValue(fee: Money) {
      const fiat = formatFiat(fiatValueOf(fee, btcMarketData));
      return fiat ? `~ ${fiat}` : '';
    }

    /* HACK -- Cat21: Upstream:
    if (!feeRates) return [];

    const { low, standard, high } = feeRates.options;
    */
    if (!quotes) return [];

    const { low, standard, high } = quotes;

    const items = [
      mapFeeQuoteToListItem(high, BtcFeeType.High, btcTxTimeMap.fastestFee, getFiatFeeValue),
      mapFeeQuoteToListItem(
        standard,
        BtcFeeType.Standard,
        btcTxTimeMap.halfHourFee,
        getFiatFeeValue
      ),
      mapFeeQuoteToListItem(low, BtcFeeType.Low, btcTxTimeMap.hourFee, getFiatFeeValue),
    ];

    return items.filter((item): item is FeesListItem => item !== null);
    /* HACK -- Cat21: Upstream:
  }, [feeRates, btcMarketData]);
    */
  }, [quotes, btcMarketData]);

  return {
    feesList,
    isLoading,
    // HACK -- Cat21: why the send cannot be priced at all, or null; the network's rates.
    error,
    highRate,
    areRatesUnknown,
  };
}
