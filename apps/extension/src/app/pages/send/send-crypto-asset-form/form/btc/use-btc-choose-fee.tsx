import { btcToSat, createMoney } from '@leather.io/utils';

import { logger } from '@shared/logger';

import { formFeeRowValue } from '@app/common/send/utils';
import { useGenerateUnsignedBitcoinTx } from '@app/common/transactions/bitcoin/use-generate-bitcoin-tx';
import { OnChooseFeeArgs } from '@app/components/bitcoin-fees-list/bitcoin-fees-list';
import { useSignBitcoinTx } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';

import { useCalculateMaxBitcoinSpend } from '../../../../../common/hooks/balance/use-calculate-max-spend';
import { useSendFormNavigate } from '../../hooks/use-send-form-navigate';
import { useBtcChooseFeeState } from './btc-choose-fee';

export function useBtcChooseFee() {
  const { isSendingMax, txValues, utxos } = useBtcChooseFeeState();
  const sendFormNavigate = useSendFormNavigate();
  const generateTx = useGenerateUnsignedBitcoinTx();
  const calcMaxSpend = useCalculateMaxBitcoinSpend();
  const signTx = useSignBitcoinTx();
  const amountAsMoney = createMoney(btcToSat(txValues.amount).toNumber(), 'BTC');

  /* HACK -- Cat21: what the transaction sends at a fee rate, for the
     transaction and for the amount on the fee page. */
  function amountAtRate(feeRate?: number) {
    return isSendingMax ? calcMaxSpend(txValues.recipient, utxos, feeRate).amount : amountAsMoney;
  }

  return {
    amountAsMoney,
    amountAtRate,

    /* HACK -- Cat21: the fee comes from the transaction. Upstream:
    async previewTransaction({ feeRate, feeValue, time, isCustomFee }: OnChooseFeeArgs) {
    */
    async previewTransaction({ feeRate, time, isCustomFee }: OnChooseFeeArgs) {
      /* HACK -- Cat21: Upstream:
      const amount = isSendingMax
        ? calcMaxSpend(txValues.recipient, utxos, feeRate).amount
        : amountAsMoney;
      */
      const amount = amountAtRate(feeRate);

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
      if (!resp) return logger.error('Attempted to generate raw tx, but no tx exists');

      const signedTx = await signTx(resp.psbt, resp.signingConfig);

      if (!signedTx) return logger.error('Attempted to sign tx, but no tx exists');

      signedTx.finalize();

      void sendFormNavigate.toConfirmAndSignBtcTransaction({
        tx: signedTx.hex,
        recipient: txValues.recipient,
        /* HACK -- Cat21: what the signed transaction pays. Upstream:
        fee: feeValue,
        */
        fee: resp.fee,
        feeRowValue,
        // HACK -- Cat21: for the fee row of the review page.
        feeRate,
        droppedChange: resp.droppedChange,
        time,
      });
    },
  };
}
