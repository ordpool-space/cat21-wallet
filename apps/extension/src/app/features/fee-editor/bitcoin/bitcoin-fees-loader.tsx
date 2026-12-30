import { BitcoinError } from '@leather.io/bitcoin';
import type { OwnedUtxo } from '@leather.io/models';
import type { AccountRequest } from '@leather.io/services';
import { createMoney } from '@leather.io/utils';

import type { TransferRecipient } from '@shared/models/form.model';

/* HACK -- Cat21: the options are priced over the plain send's coins. Upstream:
import { useBitcoinTransactionFees } from '@app/query/bitcoin/fees/bitcoin-transaction-fees.hooks';
*/
import {
  coversEveryOption,
  usePlainSendFeeQuotes,
} from '@app/features/plain-send-coins/plain-send-fees';

import type { Fee, Fees } from '../fee-editor.context';
import { getBitcoinFee, getBitcoinSendMaxFee } from './bitcoin-fees.utils';
import { useBitcoinFees } from './use-bitcoin-fees';

interface BitcoinFees {
  fees: Fees;
  isLoading: boolean;
  getCustomFee(rate: number): Fee;
  // HACK -- Cat21: false while the fees come from rates that are too old.
  areFeesCurrent: boolean;
}

interface BitcoinFeesLoaderProps {
  account: AccountRequest;
  children({ fees, isLoading, getCustomFee, areFeesCurrent }: BitcoinFees): React.ReactNode;
  isSendingMax?: boolean;
  /* HACK -- Cat21: an open request keeps the fees it shows when the rates
     behind them become too old; a request that opens waits for current ones. */
  keepsLastRates: boolean;
  recipients: TransferRecipient[];
  utxos: OwnedUtxo[];
}
/* HACK -- Cat21: `account` stays in the props for the callers; the options
   come from the plain send's coins. Upstream:
export function BitcoinFeesLoader({
  account,
  children,
*/
export function BitcoinFeesLoader({
  children,
  isSendingMax,
  keepsLastRates,
  recipients,
  utxos,
}: BitcoinFeesLoaderProps) {
  /* HACK -- Cat21: every option is priced over `utxos`, the plain send's
     spendable coins (`usePlainSendFeeQuotes`), so the fee shown is the fee the
     built transaction pays. Upstream:
  const {
    data: feeRates,
    isLoading,
    error,
  } = useBitcoinTransactionFees({
    account,
    recipients,
    isMaxSpend: isSendingMax,
  });
  const fees = useBitcoinFees({ feeRates });
  */
  const { quotes, lastQuotes, isLoading, highRate } = usePlainSendFeeQuotes({
    recipients,
    utxos,
    isSendingMax: isSendingMax ?? false,
    /* HACK -- Cat21: its screens price a send that is being made, so the
       rates are wanted. */
    enabled: true,
  });
  const offered = keepsLastRates ? lastQuotes : quotes;
  const coveredQuotes = offered != null && coversEveryOption(offered) ? offered : null;
  const fees = useBitcoinFees({
    feeRates: coveredQuotes ? { chain: 'bitcoin', options: coveredQuotes } : undefined,
  });

  function getCustomFee(feeRate: number): Fee {
    const determineUtxosForFeeArgs = {
      recipients,
      utxos,
      feeRate,
    };
    const fee = isSendingMax
      ? getBitcoinSendMaxFee(determineUtxosForFeeArgs)
      : getBitcoinFee(determineUtxosForFeeArgs);

    return {
      priority: 'custom',
      feeRate,
      txFee: fee ?? createMoney(0, 'BTC'),
      time: '',
    };
  }
  /* HACK -- Cat21: an option the spendable coins do not cover is a shortfall,
     thrown as the insufficient-funds error; the screen in front of this loader
     (`RpcSendTransferContainer`) says so first, with the kept-out coins. Upstream:
  if (error instanceof BitcoinError && error.message === 'InsufficientFunds') {
    throw error;
  }
  */
  if (offered != null && coveredQuotes == null) throw new BitcoinError('InsufficientFunds');

  if (!fees) return null;
  return children({ fees, isLoading, getCustomFee, areFeesCurrent: highRate != null });
}
