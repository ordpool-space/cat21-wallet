import type { MarketData, Money } from '@leather.io/models';
import {
  baseCurrencyAmountInQuote,
  createMoney,
  isMoneyGreaterThanZero,
  unitToFractionalUnit,
} from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import type { SwapAsset } from '@app/query/common/alex-sdk/alex-sdk.hooks';

export function convertSwapAssetBalanceToFiat(asset: SwapAsset) {
  if (
    !asset.marketData ||
    (!!asset.balance &&
      isMoneyGreaterThanZero(asset.balance) &&
      !isMoneyGreaterThanZero(asset.marketData.price))
  )
    // adjustment for assets with balance but no price data
    /* HACK -- Cat21: no fiat value, not a dash, when no price is known
       (FAMILY_UX money format). Upstream:
    return '-';
    */
    return '';
  return formatCurrency(baseCurrencyAmountInQuote(asset.balance, asset.marketData));
}

/* HACK -- Cat21: no fiat value when no price is known. Upstream:
export function convertInputAmountValueToFiat(balance: Money, price: MarketData, value: string) {
*/
export function convertInputAmountValueToFiat(
  balance: Money,
  price: MarketData | null,
  value: string
) {
  if (!price) return;
  const valueAsMoney = createMoney(
    unitToFractionalUnit(balance.decimals)(value),
    balance.symbol,
    balance.decimals
  );

  if (!isMoneyGreaterThanZero(valueAsMoney)) return;
  return baseCurrencyAmountInQuote(valueAsMoney, price);
}

export function toCommaSeparatedWithAnd(list: string[]) {
  let result = '';
  if (list.length) result = list[list.length - 1];
  if (list.length > 1) result = `${list[list.length - 2]} and ${result}`;
  if (list.length > 2) result = `${list.slice(0, -2).join(', ')}, ${result}`;
  return result;
}

export function sortSwapAssets(assets: SwapAsset[]) {
  return assets
    .sort((a, b) => {
      const nameA = (a.displayName ?? a.name).toLowerCase();
      const nameB = (b.displayName ?? b.name).toLowerCase();
      if (nameA < nameB) return -1;
      if (nameA > nameB) return 1;
      return 0;
    })
    .sort((a, b) => {
      if (a.name === 'STX') return -1;
      if (b.name !== 'STX') return 1;
      return 0;
    })
    .sort((a, b) => {
      if (a.name === 'BTC') return -1;
      if (b.name !== 'BTC') return 1;
      return 0;
    });
}
