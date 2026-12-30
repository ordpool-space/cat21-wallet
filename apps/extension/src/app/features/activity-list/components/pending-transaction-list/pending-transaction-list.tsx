import type { BitcoinTx } from '@leather.io/models';

import { BitcoinTransactionItem } from '@app/components/bitcoin-transaction-item/bitcoin-transaction-item';

import { PendingTransactionListLayout } from './pending-transaction-list.layout';

// HACK -- Cat21: the list is bitcoin alone.
interface PendingTransactionListProps {
  bitcoinTxs: BitcoinTx[];
}
export function PendingTransactionList({ bitcoinTxs }: PendingTransactionListProps) {
  return (
    <PendingTransactionListLayout>
      {bitcoinTxs.map(tx => (
        <BitcoinTransactionItem key={tx.txid} transaction={tx} />
      ))}
    </PendingTransactionListLayout>
  );
}
