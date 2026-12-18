import {
  BitcoinError,
  type CoinSelectionRecipient,
  determineUtxosForSpend,
  determineUtxosForSpendAll,
} from '@leather.io/bitcoin';
import type { BitcoinTransactionFeeQuote, OwnedUtxo } from '@leather.io/models';

import { useBitcoinFeeRates } from '@app/query/bitcoin/fees/bitcoin-fee-rates.hooks';

type FeeOption = 'low' | 'standard' | 'high';

/** Each option's quote, or null where the coins do not cover it at its rate. */
type PlainSendFeeQuotes = Record<FeeOption, BitcoinTransactionFeeQuote | null>;

interface FeeQuoteArgs {
  recipients: CoinSelectionRecipient[];
  /** The plain send's spendable coins (`usePlainSendCoins().spendable`). */
  utxos: OwnedUtxo[];
  isSendingMax: boolean;
}

/**
 * The fee of the transaction a plain send builds at `feeRate`: the same coin
 * selection over the same coins (`determineUtxosForSpend` or
 * `determineUtxosForSpendAll`), so the fee shown is the fee paid. Null when
 * the coins do not cover it (`InsufficientFunds`); any other error is thrown.
 */
function feeQuoteOverCoins(
  feeRate: number,
  { recipients, utxos, isSendingMax }: FeeQuoteArgs
): BitcoinTransactionFeeQuote | null {
  // The selection sorts the list it is given in place; it gets a copy.
  const args = { feeRate, recipients, utxos: [...utxos] };
  try {
    const { fee, size } = isSendingMax
      ? determineUtxosForSpendAll(args)
      : determineUtxosForSpend(args);
    return {
      type: 'bitcoinFeeRate',
      value: fee,
      rate: feeRate,
      rateUnit: 'sats/vB',
      estimatedTxSize: size,
      sizeUnit: 'vB',
    };
  } catch (error) {
    if (error instanceof BitcoinError && error.message === 'InsufficientFunds') return null;
    throw error;
  }
}

/**
 * The fee options of a plain send, priced over its spendable coins at the
 * network's low, standard and high rates.
 */
export function usePlainSendFeeQuotes(args: FeeQuoteArgs): {
  quotes: PlainSendFeeQuotes | null;
  isLoading: boolean;
} {
  const { data: rates, isLoading } = useBitcoinFeeRates();
  if (!rates) return { quotes: null, isLoading };
  return {
    quotes: {
      low: feeQuoteOverCoins(rates.low.rate, args),
      standard: feeQuoteOverCoins(rates.standard.rate, args),
      high: feeQuoteOverCoins(rates.high.rate, args),
    },
    isLoading,
  };
}

/** True when every option is covered: a send at any offered rate can be built. */
export function coversEveryOption(
  quotes: PlainSendFeeQuotes
): quotes is Record<FeeOption, BitcoinTransactionFeeQuote> {
  return quotes.low != null && quotes.standard != null && quotes.high != null;
}
