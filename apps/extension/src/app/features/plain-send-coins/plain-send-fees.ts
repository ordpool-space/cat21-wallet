import {
  BitcoinError,
  type CoinSelectionRecipient,
  determineUtxosForSpend,
  determineUtxosForSpendAll,
} from '@leather.io/bitcoin';
import type { BitcoinTransactionFeeQuote, OwnedUtxo } from '@leather.io/models';

import type { BitcoinFeeRatesData } from '@app/query/bitcoin/fees/bitcoin-fee-rates.hooks';
import { useCurrentFeeRates } from '@app/query/bitcoin/fees/current-fee-rates';

type FeeOption = 'low' | 'standard' | 'high';

/** Each option's quote, or null where the coins do not cover it at its rate. */
type PlainSendFeeQuotes = Record<FeeOption, BitcoinTransactionFeeQuote | null>;

interface FeeQuoteArgs {
  recipients: CoinSelectionRecipient[];
  /** The plain send's spendable coins (`usePlainSendCoins().spendable`). */
  utxos: OwnedUtxo[];
  isSendingMax: boolean;
  /**
   * Whether the send can be offered yet. While it cannot (balance or coin set
   * unread), no fee rates are asked for.
   */
  enabled: boolean;
}

/** One option priced: its quote, a shortfall, or why the send cannot be priced at all. */
type FeeQuoteResult =
  | { state: 'covered'; quote: BitcoinTransactionFeeQuote }
  | { state: 'insufficient' }
  | { state: 'invalid'; reason: string };

/** The words for a selection error, from its key (`BitcoinError`) or message. */
function invalidReason(error: unknown): string {
  if (error instanceof BitcoinError && error.message === 'InvalidAddress') {
    return 'The recipient address is not a valid bitcoin address.';
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * The fee of the transaction a plain send builds at `feeRate`: the same coin
 * selection over the same coins (`determineUtxosForSpend` or
 * `determineUtxosForSpendAll`), so the fee shown is the fee paid. The coins not
 * covering it is `insufficient`; any other error (a recipient that is not a
 * valid address) is `invalid` with its reason. It runs during render, so it
 * answers, never throws.
 */
function feeQuoteOverCoins(
  feeRate: number,
  { recipients, utxos, isSendingMax }: FeeQuoteArgs
): FeeQuoteResult {
  // The selection sorts the list it is given in place; it gets a copy.
  const args = { feeRate, recipients, utxos: [...utxos] };
  try {
    const { fee, size } = isSendingMax
      ? determineUtxosForSpendAll(args)
      : determineUtxosForSpend(args);
    return {
      state: 'covered',
      quote: {
        type: 'bitcoinFeeRate',
        value: fee,
        rate: feeRate,
        rateUnit: 'sats/vB',
        estimatedTxSize: size,
        sizeUnit: 'vB',
      },
    };
  } catch (error) {
    if (error instanceof BitcoinError && error.message === 'InsufficientFunds') {
      return { state: 'insufficient' };
    }
    return { state: 'invalid', reason: invalidReason(error) };
  }
}

function quoteOf(result: FeeQuoteResult): BitcoinTransactionFeeQuote | null {
  return result.state === 'covered' ? result.quote : null;
}

interface PricedOptions {
  quotes: PlainSendFeeQuotes | null;
  error: string | null;
}

/** Every option priced at `rates`, or why the send cannot be priced at all. */
function priceOptions(rates: BitcoinFeeRatesData | undefined, args: FeeQuoteArgs): PricedOptions {
  if (!rates) return { quotes: null, error: null };
  const low = feeQuoteOverCoins(rates.low.rate, args);
  const standard = feeQuoteOverCoins(rates.standard.rate, args);
  const high = feeQuoteOverCoins(rates.high.rate, args);
  for (const result of [low, standard, high]) {
    if (result.state === 'invalid') return { quotes: null, error: result.reason };
  }
  return {
    quotes: { low: quoteOf(low), standard: quoteOf(standard), high: quoteOf(high) },
    error: null,
  };
}

interface PlainSendFeeQuotesRead extends PricedOptions {
  isLoading: boolean;
  /** The options at the last loaded rates, of any age: a request that is already open keeps them. */
  lastQuotes: PlainSendFeeQuotes | null;
  /** The network's high rate, which bounds a typed one; null while no current rates are loaded. */
  highRate: number | null;
  /** Asking for the rates failed and there are no current ones. */
  areRatesUnknown: boolean;
}

/**
 * The fee options of a plain send, priced over its spendable coins at the
 * network's low, standard and high rates. `error` says why the send cannot be
 * priced at all (then `quotes` is null).
 */
export function usePlainSendFeeQuotes(args: FeeQuoteArgs): PlainSendFeeQuotesRead {
  const { rates, lastRates, isLoading, isUnknown } = useCurrentFeeRates({ enabled: args.enabled });
  return {
    ...priceOptions(rates, args),
    isLoading,
    lastQuotes: priceOptions(lastRates, args).quotes,
    highRate: rates?.high.rate ?? null,
    areRatesUnknown: isUnknown,
  };
}

/** True when every option is covered: a send at any offered rate can be built. */
export function coversEveryOption(
  quotes: PlainSendFeeQuotes
): quotes is Record<FeeOption, BitcoinTransactionFeeQuote> {
  return quotes.low != null && quotes.standard != null && quotes.high != null;
}
