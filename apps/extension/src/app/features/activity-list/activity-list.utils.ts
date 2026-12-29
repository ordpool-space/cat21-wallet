import type { BitcoinTx } from '@leather.io/models';

import type { TransactionListBitcoinTx } from './components/transaction-list/transaction-list.model';

/* HACK -- Cat21: the activity list holds bitcoin transactions only. */

function createBitcoinTxTypeWrapper(tx: BitcoinTx): TransactionListBitcoinTx {
  return {
    blockchain: 'bitcoin',
    transaction: tx,
  };
}

export function convertBitcoinTxsToListType(txs?: BitcoinTx[]) {
  if (!txs) return [];
  const confirmedTxs = txs.filter(tx => tx.status.confirmed);
  return confirmedTxs.map(tx => createBitcoinTxTypeWrapper(tx));
}
