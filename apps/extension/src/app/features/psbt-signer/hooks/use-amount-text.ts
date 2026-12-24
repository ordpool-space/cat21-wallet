import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { formatFiat } from '@app/common/fiat-value';
import { useCalculateBitcoinFiatValue } from '@app/query/common/market-data/market-data.hooks';

/** An amount as a sentence names it: with its value in dollars when a price is known. */
export function useAmountText() {
  const calculateBitcoinFiatValue = useCalculateBitcoinFiatValue();
  return (sats: bigint) => {
    const money = createMoney(Number(sats), 'BTC');
    const fiat = formatFiat(calculateBitcoinFiatValue(money));
    return fiat ? `${formatCurrency(money)} (${fiat})` : formatCurrency(money);
  };
}
