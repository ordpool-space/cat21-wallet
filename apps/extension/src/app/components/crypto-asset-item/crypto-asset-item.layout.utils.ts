import type { Money } from '@leather.io/models';

import { formatCurrency } from '@app/common/currency-formatter';

export function parseCryptoAssetBalance(availableBalance: Money) {
  /* HACK -- Cat21: every digit and the unit, so nothing is shortened. Upstream:
  const availableBalanceString = formatCurrency(availableBalance, {
    showCurrency: false,
    compactThreshold: Infinity,
  });
  const formattedBalance = {
    isCompact: availableBalance.amount
      .shiftedBy(-availableBalance.decimals)
      .isGreaterThan(1_000_000),
    value: formatCurrency(availableBalance, { preset: 'shorthand-balance' }),
  };
  */
  const availableBalanceString = formatCurrency(availableBalance);
  const formattedBalance = { isCompact: false, value: availableBalanceString };

  return {
    availableBalanceString,
    formattedBalance,
  };
}
