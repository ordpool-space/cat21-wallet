import type { Money } from '@leather.io/models';

/* HACK -- Cat21: a send form has the values of a bitcoin send only. */

export interface BitcoinSendFormValues {
  amount: number | string;
  fee: number | string;
  feeCurrency: string;
  feeType: string;
  memo: string;
  recipient: string;
  recipientBnsName: string;
  symbol: string;
}

export interface TransferRecipient {
  address: string;
  amount: Money;
}
