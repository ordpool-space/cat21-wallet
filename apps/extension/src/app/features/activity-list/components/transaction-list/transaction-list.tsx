import { useMemo } from 'react';

import { Box } from 'leather-styles/jsx';

import { BitcoinTransactionItem } from '@app/components/bitcoin-transaction-item/bitcoin-transaction-item';

import { useTransactionListRender } from './hooks/use-transaction-list-render';
import { TransactionListLayout } from './transaction-list.layout';
import type { TransactionListBitcoinTx } from './transaction-list.model';
import { createTxDateFormatList } from './transaction-list.utils';
import { TransactionsByDateLayout } from './transactions-by-date.layout';

interface TransactionListProps {
  bitcoinTxs: TransactionListBitcoinTx[];
  currentBitcoinAddress: string;
}

export function TransactionList({ bitcoinTxs, currentBitcoinAddress }: TransactionListProps) {
  const { intersectionSentinel, visibleTxsNum } = useTransactionListRender({
    currentBitcoinAddress,
  });
  const txsGroupedByDate = useMemo(
    () => (bitcoinTxs.length ? createTxDateFormatList(bitcoinTxs) : []),
    [bitcoinTxs]
  );

  const groupedByDateTxsLength = useMemo(() => {
    return txsGroupedByDate.reduce((acc: Record<string, number>, item, index) => {
      acc[index] = item.txs.length + (acc[index - 1] || 0);
      return acc;
    }, {});
  }, [txsGroupedByDate]);

  return (
    <TransactionListLayout>
      {txsGroupedByDate.map(({ date, displayDate, txs }, dateIndex) => {
        const prevVal = groupedByDateTxsLength[dateIndex - 1] || 0;
        // hide dates with no visible txs
        if (prevVal > visibleTxsNum) {
          return null;
        }

        return (
          <TransactionsByDateLayout date={date} displayDate={displayDate} key={date}>
            {txs.map((tx, txIndex) => {
              // hide txs that are not visible
              if (prevVal + txIndex > visibleTxsNum) return null;
              // HACK -- Cat21: the list is bitcoin alone.
              return (
                <BitcoinTransactionItem key={tx.transaction.txid} transaction={tx.transaction} />
              );
            })}
          </TransactionsByDateLayout>
        );
      })}
      <Box ref={intersectionSentinel} />
    </TransactionListLayout>
  );
}
