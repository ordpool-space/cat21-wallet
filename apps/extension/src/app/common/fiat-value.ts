/* HACK -- Cat21: the fiat half of a money figure, which is absent when no
   price is known (FAMILY_UX money format: never a zero in its place). */
import type { MarketData, Money } from '@leather.io/models';
import { baseCurrencyAmountInQuote } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';

/** The value in the price's quote currency, or null when no price is known. */
export function fiatValueOf(value: Money, marketData: MarketData | null): Money | null {
  return marketData ? baseCurrencyAmountInQuote(value, marketData) : null;
}

/** A fiat value as text, or the empty text when there is none. */
export function formatFiat(value: Money | null): string {
  return value ? formatCurrency(value) : '';
}
