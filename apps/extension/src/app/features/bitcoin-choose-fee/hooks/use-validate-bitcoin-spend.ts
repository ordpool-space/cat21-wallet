import { useState } from 'react';

import type { Money } from '@leather.io/models';
import { createMoney, subtractMoney, sumMoney } from '@leather.io/utils';

/* HACK -- Cat21: the three-state balance; no spend passes while it is unknown. Upstream:
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';

export function useValidateBitcoinSpend(amount?: Money, isSendingMax?: boolean) {
  const [showInsufficientBalanceError, setShowInsufficientBalanceError] = useState(false);
  /* HACK -- Cat21: Upstream:
  const { btc: balance } = useCurrentBtcBalanceWithFallback();
  */
  const balanceState = useCurrentBtcBalance();

  return {
    showInsufficientBalanceError,
    onValidateBitcoinFeeSpend(feeValue: number) {
      /* HACK -- Cat21: an unknown balance covers nothing, and it is no
         shortfall either: the screen says the balance is unknown. */
      if (balanceState.state !== 'known') return false;
      const balance = balanceState.btc;
      const feeAsMoney = createMoney(feeValue, 'BTC');

      if (feeAsMoney.amount.isGreaterThan(balance.availableBalance.amount)) {
        setShowInsufficientBalanceError(true);
        return false;
      }
      return true;
    },
    onValidateBitcoinAmountSpend(feeValue: number) {
      /* HACK -- Cat21: as above, no spend passes against an unknown balance. */
      if (balanceState.state !== 'known') return false;
      const balance = balanceState.btc;
      const feeAsMoney = createMoney(feeValue, 'BTC');

      if (!amount) {
        throw new Error('Amount should be defined to validate total spend');
      }

      const totalSpend = isSendingMax
        ? subtractMoney(balance.availableBalance, feeAsMoney)
        : sumMoney([amount, feeAsMoney]);

      if (totalSpend.amount.isGreaterThan(balance.availableBalance.amount)) {
        setShowInsufficientBalanceError(true);
        return false;
      }

      return true;
    },
  };
}
