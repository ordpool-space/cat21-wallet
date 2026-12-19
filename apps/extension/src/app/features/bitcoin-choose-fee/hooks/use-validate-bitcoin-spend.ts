import { useState } from 'react';

import type { Money } from '@leather.io/models';
import { createMoney, subtractMoney, sumMoney } from '@leather.io/utils';

// HACK -- Cat21: the spend is checked against the coins a plain send may spend.
import { spendableSats } from '@app/features/plain-send-coins/plain-send-coins.model';
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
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
  const sendCoins = usePlainSendCoins();
  /* HACK -- Cat21: what the send can pay from: the total of its spendable
     coins, not the balance, which counts coins it keeps out. Null while the
     coins are not settled, which passes nothing. */
  const spendable =
    sendCoins.status === 'ready' ? createMoney(spendableSats(sendCoins), 'BTC') : null;

  return {
    showInsufficientBalanceError,
    onValidateBitcoinFeeSpend(feeValue: number) {
      /* HACK -- Cat21: an unknown balance covers nothing, and it is no
         shortfall either: the screen says the balance is unknown. */
      if (balanceState.state !== 'known') return false;
      /* HACK -- Cat21: Upstream:
      const balance = balanceState.btc;
      */
      if (spendable == null) return false;
      const feeAsMoney = createMoney(feeValue, 'BTC');

      /* HACK -- Cat21: Upstream:
      if (feeAsMoney.amount.isGreaterThan(balance.availableBalance.amount)) {
      */
      if (feeAsMoney.amount.isGreaterThan(spendable.amount)) {
        setShowInsufficientBalanceError(true);
        return false;
      }
      return true;
    },
    onValidateBitcoinAmountSpend(feeValue: number) {
      /* HACK -- Cat21: as above, no spend passes against an unknown balance. */
      if (balanceState.state !== 'known') return false;
      /* HACK -- Cat21: Upstream:
      const balance = balanceState.btc;
      */
      if (spendable == null) return false;
      const feeAsMoney = createMoney(feeValue, 'BTC');

      if (!amount) {
        throw new Error('Amount should be defined to validate total spend');
      }

      /* HACK -- Cat21: against the spendable total. Upstream:
      const totalSpend = isSendingMax
        ? subtractMoney(balance.availableBalance, feeAsMoney)
        : sumMoney([amount, feeAsMoney]);

      if (totalSpend.amount.isGreaterThan(balance.availableBalance.amount)) {
      */
      const totalSpend = isSendingMax
        ? subtractMoney(spendable, feeAsMoney)
        : sumMoney([amount, feeAsMoney]);

      if (totalSpend.amount.isGreaterThan(spendable.amount)) {
        setShowInsufficientBalanceError(true);
        return false;
      }

      return true;
    },
  };
}
