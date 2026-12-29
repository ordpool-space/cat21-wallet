// HACK -- Cat21: the activity list is bitcoin alone.
import type { BitcoinTx } from '@leather.io/models';

export interface TransactionListBitcoinTx {
  blockchain: 'bitcoin';
  transaction: BitcoinTx;
}
