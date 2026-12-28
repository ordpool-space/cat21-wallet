import type { Money } from '@leather.io/models';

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
