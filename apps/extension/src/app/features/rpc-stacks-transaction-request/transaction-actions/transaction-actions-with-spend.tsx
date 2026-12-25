import { useMemo } from 'react';

import type { Money } from '@leather.io/models';
import { Approver } from '@leather.io/ui';
import { baseCurrencyAmountInQuote, sumMoney } from '@leather.io/utils';

import { closeWindow } from '@shared/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { getTransactionActions } from '@app/components/rpc-transaction-request/get-transaction-actions';
import { TransactionActionsTitle } from '@app/components/rpc-transaction-request/transaction-actions-title';
import { TransactionError } from '@app/components/rpc-transaction-request/transaction-error';
import { useFeeEditorContext } from '@app/features/fee-editor/fee-editor.context';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';

import { useRpcTransactionRequest } from '../use-rpc-transaction-request';

interface TransactionActionsWithSpendProps {
  isLoading: boolean;
  isSponsored: boolean;
  txAmount: Money;
  onApprove(): Promise<void>;
  /* HACK -- Cat21: what else the window shows and the person can change (`textOfShown`). */
  shown: string;
}
export function TransactionActionsWithSpend({
  isLoading,
  isSponsored,
  txAmount,
  onApprove,
  shown,
}: TransactionActionsWithSpendProps) {
  const { availableBalance, marketData, selectedFee } = useFeeEditorContext();
  const { status } = useRpcTransactionRequest();

  /* HACK -- Cat21: without a price the total stays in the token's own unit,
     and the balance comparison below (fiat against the token balance, an
     upstream defect listed for the Stacks removal) is not made. Upstream:
  const totalSpend = useMemo(() => {
    const fee = selectedFee?.txFee;
    if (!fee) return txAmount;
    return baseCurrencyAmountInQuote(sumMoney([txAmount, fee]), marketData);
  }, [marketData, selectedFee?.txFee, txAmount]);

  // TODO LEA-2537: Refactor error state
  const isInsufficientBalance =
    !isSponsored && availableBalance.amount.isLessThan(totalSpend.amount);
  */
  const totalSpend = useMemo(() => {
    const fee = selectedFee?.txFee;
    if (!fee) return txAmount;
    if (!marketData) return sumMoney([txAmount, fee]);
    return baseCurrencyAmountInQuote(sumMoney([txAmount, fee]), marketData);
  }, [marketData, selectedFee?.txFee, txAmount]);

  // TODO LEA-2537: Refactor error state
  const isInsufficientBalance =
    !isSponsored &&
    (marketData !== null || !selectedFee?.txFee) &&
    availableBalance.amount.isLessThan(totalSpend.amount);

  return (
    <Approver.Actions
      actions={getTransactionActions({
        isLoading,
        isBroadcasting: status === 'broadcasting',
        isSubmitted: status === 'submitted',
        isError: isInsufficientBalance,
        // HACK -- Cat21: see `ApproveButton`. The price is not part of it.
        shown: textOfShown([txAmount, selectedFee?.txFee, isSponsored, shown]),
        onCancel: () => closeWindow(),
        onApprove,
      })}
    >
      <TransactionActionsTitle isLoading={isLoading} amount={formatCurrency(totalSpend)} />
      <TransactionError isInsufficientBalance={isInsufficientBalance} isLoading={isLoading} />
    </Approver.Actions>
  );
}
