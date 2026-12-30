import { formatSatsWithFiat } from 'ordpool-sdk/core';

import type { MarketData, Money } from '@leather.io/models';

import { formatCurrency, satsOf } from '@app/common/currency-formatter';
import { fiatRateOf } from '@app/features/cat21-confirmation/cat21-cost-line.model';

/* HACK -- Cat21: the total a site's send request spends, in bitcoin by its size, with its value
   in dollars when there is a price. */
export function totalSpendText(total: Money, marketData: MarketData | null): string {
  const fiat = fiatRateOf(marketData?.price ?? null);
  return fiat ? formatSatsWithFiat(satsOf(total), fiat.rate, fiat) : formatCurrency(total);
}
