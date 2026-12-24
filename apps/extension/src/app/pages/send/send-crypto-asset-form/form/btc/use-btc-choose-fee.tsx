import { bytesToHex } from '@noble/hashes/utils';

import { btcToSat, createMoney } from '@leather.io/utils';

import { logger } from '@shared/logger';

/* HACK -- Cat21: the transaction comes from `useBtcSendTransaction`. Upstream:
import { useGenerateUnsignedBitcoinTx } from '@app/common/transactions/bitcoin/use-generate-bitcoin-tx';
import { useSignBitcoinTx } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';
import { useCalculateMaxBitcoinSpend } from '../../../../../common/hooks/balance/use-calculate-max-spend';
import { formFeeRowValue } from '@app/common/send/utils';
*/
import { OnChooseFeeArgs } from '@app/components/bitcoin-fees-list/bitcoin-fees-list';
import { useFeeRatesAtClick } from '@app/query/bitcoin/fees/current-fee-rates';

import { useSendFormNavigate } from '../../hooks/use-send-form-navigate';
import { useBtcChooseFeeState } from './btc-choose-fee';
import { useBtcSendTransaction } from './use-btc-send-transaction';

export function useBtcChooseFee() {
  const { isSendingMax, txValues, utxos } = useBtcChooseFeeState();
  const sendFormNavigate = useSendFormNavigate();
  const amountAsMoney = createMoney(btcToSat(txValues.amount).toNumber(), 'BTC');
  // HACK -- Cat21: the transaction the review page shows, and calculates again when it is too old.
  const { amountAtRate, buildAt, sign, notSigned, closeNotSigned } = useBtcSendTransaction({
    recipient: txValues.recipient,
    amount: amountAsMoney,
    isSendingMax,
    utxos,
  });
  // HACK -- Cat21: the age of the fee rates at the click.
  const { readNow } = useFeeRatesAtClick();

  return {
    amountAsMoney,
    // HACK -- Cat21: why the last try signed nothing.
    notSigned,
    closeNotSigned,
    /* HACK -- Cat21: what the transaction sends at a fee rate, for the amount
       on the fee page. */
    amountAtRate,

    /* HACK -- Cat21: the fee comes from the transaction, the choice goes along. Upstream:
    async previewTransaction({ feeRate, feeValue, time, isCustomFee }: OnChooseFeeArgs) {
    */
    async previewTransaction({ feeRate, time, choice }: OnChooseFeeArgs) {
      closeNotSigned();
      // HACK -- Cat21: no fee is chosen with fee rates that are too old; the page says so.
      if (readNow() == null) return;
      /* HACK -- Cat21: Upstream:
      const amount = isSendingMax
        ? calcMaxSpend(txValues.recipient, utxos, feeRate).amount
        : amountAsMoney;

      const resp = generateTx(
        {
          amount,
          recipients: [
            {
              address: txValues.recipient,
              amount,
            },
          ],
        },
        feeRate,
        utxos,
        isSendingMax
      );
      const feeRowValue = formFeeRowValue(feeRate, isCustomFee);
      */
      const calculatedAt = Date.now();
      const resp = buildAt(feeRate);
      if (!resp) return logger.error('Attempted to generate raw tx, but no tx exists');

      /* HACK -- Cat21: signed and finalized in `sign`. Upstream:
      const signedTx = await signTx(resp.psbt, resp.signingConfig);

      if (!signedTx) return logger.error('Attempted to sign tx, but no tx exists');

      signedTx.finalize();

      void sendFormNavigate.toConfirmAndSignBtcTransaction({
        tx: signedTx.hex,
        recipient: txValues.recipient,
        fee: feeValue,
        feeRowValue,
        time,
      });
      */
      const tx = await sign(resp);
      if (tx === null) return;
      void sendFormNavigate.toConfirmAndSignBtcTransaction({
        tx,
        unsignedTx: resp.hex,
        psbt: bytesToHex(resp.psbt),
        values: txValues,
        isSendingMax,
        fee: resp.fee,
        feeRate,
        droppedChange: resp.droppedChange,
        choice,
        calculatedAt,
        change: null,
        time,
      });
    },
  };
}
