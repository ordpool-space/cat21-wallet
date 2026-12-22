import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import { createRpcSuccessResponse } from '@leather.io/rpc';
import { delay } from '@leather.io/utils';

import { logger } from '@shared/logger';
/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';
import { analytics } from '@shared/utils/analytics';

import { useGenerateUnsignedBitcoinTx } from '@app/common/transactions/bitcoin/use-generate-bitcoin-tx';
import { getTransactionActions } from '@app/components/rpc-transaction-request/get-transaction-actions';
import { useFeeEditorContext } from '@app/features/fee-editor/fee-editor.context';
import { useAssertPickedCoinsOnNetwork } from '@app/features/psbt-signer/hooks/use-assert-picked-coins-on-network';
import { useBitcoinBroadcastTransaction } from '@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction';
import { useSignBitcoinTx } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';

import { useRpcSendTransferContext } from './rpc-send-transfer.context';

export function useRpcSendTransferActions() {
  const { availableBalance, selectedFee } = useFeeEditorContext();
  const { amount, documentId, isLoadingBalance, recipients, requestId, tabId, utxos } =
    useRpcSendTransferContext();
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const generateTx = useGenerateUnsignedBitcoinTx({ throwError: true });
  const signTransaction = useSignBitcoinTx();
  // HACK -- Cat21: the request names the network, so the coins are checked on it.
  const assertPickedCoinsOnNetwork = useAssertPickedCoinsOnNetwork();
  const { broadcastTx } = useBitcoinBroadcastTransaction();
  const navigate = useNavigate();

  const isInsufficientBalance = availableBalance.amount.isLessThan(amount.amount);

  const approverActions = useMemo(() => {
    function onCancel() {
      closeWindow();
    }

    async function onApprove() {
      setIsBroadcasting(true);

      function onError(e: unknown) {
        setIsBroadcasting(false);
        logger.error('Error broadcasting tx', e);
        void navigate(RouteUrls.SendBtcError, {
          state: {
            error: e,
          },
        });
      }

      try {
        const feeRate = selectedFee?.feeRate;
        if (!feeRate) return logger.error('No fee rate to generate tx');
        const resp = generateTx({ amount, recipients }, feeRate, utxos);
        if (!resp) return logger.error('Attempted to generate raw tx, but no tx exists');

        // HACK -- Cat21: a signature needs every coin on the network the request names.
        await assertPickedCoinsOnNetwork(resp.psbt);

        const tx = await signTransaction(resp.psbt, resp.signingConfig);

        tx.finalize();

        await broadcastTx({
          tx: tx.hex,
          async onSuccess(txid) {
            setIsBroadcasting(false);

            analytics.track('broadcast_transaction', {
              symbol: 'btc',
              amount: amount.amount.toNumber(),
            });

            void sendMessageToOriginatingFrame(
              { documentId, tabId },
              createRpcSuccessResponse('sendTransfer', {
                id: requestId,
                result: { txid },
              })
            );

            setIsSubmitted(true);
            await delay(500);
            closeWindow();
          },
          onError,
        });
      } catch (error) {
        onError(error);
      } finally {
        setIsBroadcasting(false);
      }
    }

    return getTransactionActions({
      isLoading: isLoadingBalance,
      isError: isInsufficientBalance,
      isBroadcasting,
      isSubmitted,
      onCancel,
      onApprove,
    });
  }, [
    isLoadingBalance,
    isInsufficientBalance,
    isBroadcasting,
    isSubmitted,
    navigate,
    selectedFee?.feeRate,
    generateTx,
    amount,
    documentId,
    recipients,
    utxos,
    signTransaction,
    assertPickedCoinsOnNetwork,
    broadcastTx,
    tabId,
    requestId,
  ]);

  return {
    approverActions,
    isBroadcasting,
    isSubmitted,
  };
}
