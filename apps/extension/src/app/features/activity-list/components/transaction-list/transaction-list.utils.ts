import dayjs from 'dayjs';

import { isUndefined } from '@leather.io/utils';

import { displayDate, isoDateToLocalDateSafe, todaysIsoDate } from '@app/common/date-utils';
import type { TransactionListBitcoinTx } from '@app/features/activity-list/components/transaction-list/transaction-list.model';

function compareDescending<T>(a: T, b: T): number {
  if (a > b) return -1;
  if (a < b) return 1;
  return 0;
}

// HACK -- Cat21: the list is bitcoin alone.
function getTransactionTime({ transaction }: TransactionListBitcoinTx) {
  if (!transaction.status.block_time) return;
  return dayjs.unix(transaction.status.block_time).format();
}

function groupTxsByDateMap(txs: TransactionListBitcoinTx[]) {
  return txs
    .sort((a, b) => {
      const aBlockHeight = a.transaction.status.block_height;
      const bBlockHeight = b.transaction.status.block_height;

      if (!aBlockHeight || !bBlockHeight) return 0;
      return compareDescending(aBlockHeight, bBlockHeight);
    })
    .sort((a, b) => {
      const aTime = getTransactionTime(a);
      const bTime = getTransactionTime(b);

      if (!aTime || !bTime) return 0;

      const aMsTime = new Date(aTime).getTime();
      const bMsTime = new Date(bTime).getTime();

      return compareDescending(aMsTime, bMsTime);
    })
    .reduce((txsByDate, tx) => {
      const time = getTransactionTime(tx);
      const date = time ? isoDateToLocalDateSafe(time) : undefined;
      if (isUndefined(date)) {
        const today = todaysIsoDate();
        txsByDate.set(today, [...(txsByDate.get(today) || []), tx]);
      } else {
        if (!txsByDate.has(date)) {
          txsByDate.set(date, []);
        }
        txsByDate.set(date, [...(txsByDate.get(date) || []), tx]);
      }
      return txsByDate;
    }, new Map<string, TransactionListBitcoinTx[]>());
}

function formatTxDateMapAsList(txMap: Map<string, TransactionListBitcoinTx[]>) {
  return [...txMap.keys()].map(date => ({
    date,
    displayDate: displayDate(date),
    txs: txMap.get(date) ?? [],
  }));
}

function sortGroupedTransactions(
  txs: {
    date: string;
    displayDate: string;
    txs: TransactionListBitcoinTx[];
  }[]
) {
  return txs.sort((a, b) => compareDescending(a.date, b.date));
}

export function createTxDateFormatList(bitcoinTxs: TransactionListBitcoinTx[]) {
  const formattedTxs = formatTxDateMapAsList(groupTxsByDateMap([...bitcoinTxs]));
  return sortGroupedTransactions(formattedTxs);
}
