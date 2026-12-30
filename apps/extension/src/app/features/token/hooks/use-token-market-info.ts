import type { FungibleCryptoAsset, Money } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { useAssetDescription } from '@app/query/assets/fungible-asset-info.query';
import { useMarketData } from '@app/query/common/market-data/market-data.query';
import { usePriceChangePercentage } from '@app/query/market-history/market-history.query';

/* HACK -- Cat21: the change is measured against the price a day before,
   price / (1 + p / 100), so the difference to today's price is
   price * p / (100 + p), not p percent of today's price. Upstream:
function calculatePriceChangeDelta(price: Money, changePercent: number): Money {
  const deltaAmount = price.amount.multipliedBy(changePercent).dividedBy(100);
  return createMoney(deltaAmount, price.symbol);
}
*/
function calculatePriceChangeDelta(price: Money, changePercent: number): Money | undefined {
  // A fall of 100 % or more leaves no price a day before to measure against.
  if (changePercent <= -100) return undefined;
  const deltaAmount = price.amount.multipliedBy(changePercent).dividedBy(100 + changePercent);
  return createMoney(deltaAmount, price.symbol);
}
interface TokenMarketInfo {
  price?: Money;
  /* HACK -- Cat21: undefined when the 24h change could not be read. Upstream:
  changePercent: number;
  */
  changePercent: number | undefined;
  priceChangeDelta?: string;
  descriptionText: string;
  /* HACK -- Cat21: the page waits for no price, and a missing one is no error of it. Upstream:
  isLoading: boolean;
  hasError: boolean;
  */
}

export function useTokenMarketInfo(asset: FungibleCryptoAsset): TokenMarketInfo {
  const marketData = useMarketData(asset);
  const description = useAssetDescription(asset);
  const priceChange = usePriceChangePercentage(asset);

  /* HACK -- Cat21: see `TokenMarketInfo`. Upstream:
  const isLoading = marketData.state === 'loading';
  const hasError = marketData.state === 'error';
  */

  const price = marketData.state === 'success' ? marketData.value.price : undefined;
  /* HACK -- Cat21: a failed read is no change of 0%. Upstream:
  const changePercent = priceChange.state === 'success' ? priceChange.value : 0;
  */
  const changePercent = priceChange.state === 'success' ? priceChange.value : undefined;
  const descriptionText =
    description.state === 'success' ? (description.value.description ?? '') : '';

  /* HACK -- Cat21: no dollar change when there is none to measure. Upstream:
  const priceChangeDelta =
    changePercent && price
      ? formatCurrency(calculatePriceChangeDelta(price, changePercent))
      : undefined;
  */
  const delta =
    changePercent && price ? calculatePriceChangeDelta(price, changePercent) : undefined;
  const priceChangeDelta = delta ? formatCurrency(delta) : undefined;

  return {
    price,
    changePercent,
    priceChangeDelta,
    descriptionText,
    /* HACK -- Cat21: see `TokenMarketInfo`. Upstream:
    isLoading,
    hasError,
    */
  };
}
