import type { MarketData, Money } from '@leather.io/models';

import { formatCurrency } from '@app/common/currency-formatter';
import { fiatValueOf, formatFiat } from '@app/common/fiat-value';

/* HACK -- Cat21: the total a site's send request spends: in fiat at a known
   price, in BTC without one (never an empty total). */
export function totalSpendText(total: Money, marketData: MarketData | null): string {
  return formatFiat(fiatValueOf(total, marketData)) || formatCurrency(total);
}
