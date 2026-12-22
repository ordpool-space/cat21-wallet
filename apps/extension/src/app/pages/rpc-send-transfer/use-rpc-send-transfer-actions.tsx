import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import * as btc from '@scure/btc-signer';

import { getPsbtTxInputs } from '@leather.io/bitcoin';
import { createRpcSuccessResponse } from '@leather.io/rpc';
// HACK -- Cat21: with `createMoney` for the shown fee.
import { createMoney, delay } from '@leather.io/utils';

import { logger } from '@shared/logger';
import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';
import { analytics } from '@shared/utils/analytics';

import { requestKeyOfPage } from '@app/common/request-key';
import { useGenerateUnsignedBitcoinTx } from '@app/common/transactions/bitcoin/use-generate-bitcoin-tx';
import { getTransactionActions } from '@app/components/rpc-transaction-request/get-transaction-actions';
import { useFeeEditorContext } from '@app/features/fee-editor/fee-editor.context';
import { useAssertPickedCoinsOnNetwork } from '@app/features/psbt-signer/hooks/use-assert-picked-coins-on-network';
import { useOpenRequest } from '@app/features/psbt-signer/hooks/use-open-request';
import { useRequestEnd } from '@app/features/psbt-signer/hooks/use-request-end';
import { useRunOnce } from '@app/features/psbt-signer/hooks/use-run-once';
import { useSigningNetwork } from '@app/features/psbt-signer/hooks/use-signing-network';
import { requestAnswers } from '@app/features/psbt-signer/request-answers';
import { RequestClosedError } from '@app/features/psbt-signer/request-closed-error';
import { RequestEndedError } from '@app/features/psbt-signer/request-ended-error';
import { useBitcoinBroadcastTransaction } from '@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction';
import { useCheckTaprootUtxos } from '@app/query/bitcoin/transaction/use-check-taproot-utxos';
import { useSignBitcoinTx } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';

import { useRpcSendTransferContext } from './rpc-send-transfer.context';
// HACK -- Cat21: the transaction on the screen is the one "Approve" signs.
import { approvalStep, buildTransaction } from './shown-transaction';

export function useRpcSendTransferActions() {
  /* HACK -- Cat21: with whether the fee rates are current. Upstream:
  const { availableBalance, selectedFee } = useFeeEditorContext();
  */
  const { availableBalance, selectedFee, areFeesCurrent } = useFeeEditorContext();
  const { amount, documentId, isLoadingBalance, recipients, requestId, tabId, utxos } =
    useRpcSendTransferContext();
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const generateTx = useGenerateUnsignedBitcoinTx({ throwError: true });
  const signTransaction = useSignBitcoinTx();
  // HACK -- Cat21: the request names the network, so the coins are checked on it.
  const assertPickedCoinsOnNetwork = useAssertPickedCoinsOnNetwork();
  // HACK -- Cat21: one approval at a time, and nothing is signed for a closed window.
  const { run, isStarted } = useRunOnce();
  const { isOpen, close } = useOpenRequest();
  // HACK -- Cat21: a request that ended is not approved again, also after a reload.
  const { isReading: isReadingEnd, reason: endReason, readAgain: readEndAgain } = useRequestEnd();
  const { bitcoinUrl } = useSigningNetwork();
  const { broadcastTx } = useBitcoinBroadcastTransaction();
  const { checkIfInputsIncludeTaproot } = useCheckTaprootUtxos();
  const navigate = useNavigate();

  /* HACK -- Cat21: the transaction whose fee is on the screen, built from the
     chosen rate and the coins when the screen opens (the fee editor is another
     route, so a new rate opens it again). "Approve" builds it once more and
     signs only when it is the same one (`approvalStep`). */
  const [shown, setShown] = useState(build);
  const [isChanged, setIsChanged] = useState(false);
  /* With no transaction to show, other coins are tried as they arrive. State
     adjusted during render, React's pattern for a changed input. */
  const coins = utxos.map(({ txid, vout }) => `${txid}:${vout}`).join();
  const [builtOver, setBuiltOver] = useState(coins);
  if (shown.kind === 'not-covered' && builtOver !== coins) {
    setBuiltOver(coins);
    setShown(build());
  }
  const isNotCovered = shown.kind === 'not-covered';
  const isWithoutTransaction = !isBroadcasting && !isSubmitted && isNotCovered;

  function build() {
    return buildTransaction(() =>
      generateTx({ amount, recipients }, selectedFee?.feeRate ?? 0, utxos)
    );
  }

  const isInsufficientBalance = availableBalance.amount.isLessThan(amount.amount);

  const approverActions = useMemo(() => {
    // HACK -- Cat21: what the site hears besides the txid, also when the window closes.
    const answers = requestAnswers({
      method: 'sendTransfer',
      requestId,
      requestKey: requestKeyOfPage(),
      frame: { documentId, tabId },
    });
    function successOf(txid: string) {
      return createRpcSuccessResponse('sendTransfer', { id: requestId, result: { txid } });
    }

    function onCancel() {
      // HACK -- Cat21: nothing to cancel once the signing started.
      if (isStarted()) return;
      close();
      closeWindow();
    }

    // HACK -- Cat21: run once at a time (`onApprove` below). Upstream:
    // async function onApprove() {
    async function signAndBroadcast() {
      // HACK -- Cat21: a transaction the person has not seen is shown, not signed.
      const approval = approvalStep(
        shown,
        buildTransaction(() => generateTx({ amount, recipients }, selectedFee?.feeRate ?? 0, utxos))
      );
      if (approval.step === 'show') {
        if (approval.next.kind === 'failed') {
          await answers.refuse();
          return onError(approval.next.error);
        }
        setShown(approval.next);
        setIsChanged(approval.next.kind === 'built');
        return;
      }

      setIsBroadcasting(true);
      let isSigned = false;

      function onError(e: unknown) {
        setIsBroadcasting(false);
        logger.error('Error broadcasting tx', e);
        void navigate(RouteUrls.SendBtcError, {
          // HACK -- Cat21: the way back does not lead to the request.
          replace: true,
          state: {
            error: e,
          },
        });
      }

      try {
        /* HACK -- Cat21: signs the shown transaction. Upstream:
        const feeRate = selectedFee?.feeRate;
        if (!feeRate) return logger.error('No fee rate to generate tx');
        const resp = generateTx({ amount, recipients }, feeRate, utxos);
        if (!resp) return logger.error('Attempted to generate raw tx, but no tx exists');
        */
        const resp = approval.tx;

        // HACK -- Cat21: the taproot warning comes before the approval, so a person who
        // declines it finds the request open as before.
        const inputs = getPsbtTxInputs(btc.Transaction.fromPSBT(resp.psbt));
        if (await checkIfInputsIncludeTaproot(inputs)) return;
        if (!isOpen()) throw new RequestClosedError();

        // HACK -- Cat21: a window closed from here on was closed after the approval.
        const approved = await answers.approve();
        // HACK -- Cat21: a signature needs every coin on the network the request names.
        await assertPickedCoinsOnNetwork(resp.psbt);
        if (!isOpen()) throw new RequestClosedError();

        const tx = await signTransaction(resp.psbt, resp.signingConfig);

        // HACK -- Cat21: a window closed from here on was closed after signing.
        isSigned = true;
        await approved.signedNotSent();

        tx.finalize();

        await broadcastTx({
          tx: tx.hex,
          // HACK -- Cat21: asked before the approval.
          skipTaprootWarning: true,
          // HACK -- Cat21: the background knows that sending begins before the request leaves.
          onBeforeSending: () => approved.sending(tx.hex, bitcoinUrl, successOf),
          async onSuccess(txid) {
            setIsBroadcasting(false);

            analytics.track('broadcast_transaction', {
              symbol: 'btc',
              amount: amount.amount.toNumber(),
            });

            /* HACK -- Cat21: also recorded as answered. Upstream:
            void sendMessageToOriginatingFrame(
              { documentId, tabId },
              createRpcSuccessResponse('sendTransfer', {
                id: requestId,
                result: { txid },
              })
            );
            */
            await approved.succeed(successOf(txid));

            setIsSubmitted(true);
            await delay(500);
            closeWindow();
          },
          // HACK -- Cat21: the site hears whether it was sent. Upstream:
          // onError,
          onError(e) {
            void approved.sendingFailed(tx.hex, e);
            onError(e);
          },
        });
      } catch (error) {
        // HACK -- Cat21: the closed request has its answer already.
        if (error instanceof RequestClosedError) return;
        // HACK -- Cat21: and so has a request that ended before; the dialog says so.
        if (error instanceof RequestEndedError) return readEndAgain();
        // HACK -- Cat21: the site hears of a refusal at once; after signing, `answers`
        // has told it, or keeps for it, that nothing was sent.
        if (!isSigned) await answers.refuse();
        onError(error);
      } finally {
        setIsBroadcasting(false);
      }
    }

    // HACK -- Cat21: two clicks within one render make one transaction.
    function onApprove() {
      // HACK -- Cat21: the person cancelled already.
      if (!isOpen()) return;
      return run(signAndBroadcast);
    }

    return getTransactionActions({
      isLoading: isLoadingBalance,
      /* HACK -- Cat21: also when the coins do not cover the chosen rate. Upstream:
      isError: isInsufficientBalance,
      */
      isError: isInsufficientBalance || isWithoutTransaction,
      isBroadcasting,
      isSubmitted,
      // HACK -- Cat21: a request that ended is not approved again, and none while the
      // fee rates are too old.
      isApproveOff: isReadingEnd || endReason !== null || !areFeesCurrent,
      onCancel,
      onApprove,
    });
  }, [
    isLoadingBalance,
    isInsufficientBalance,
    isWithoutTransaction,
    areFeesCurrent,
    isBroadcasting,
    isSubmitted,
    navigate,
    shown,
    selectedFee?.feeRate,
    generateTx,
    amount,
    documentId,
    recipients,
    utxos,
    signTransaction,
    assertPickedCoinsOnNetwork,
    checkIfInputsIncludeTaproot,
    broadcastTx,
    tabId,
    requestId,
    run,
    isStarted,
    isOpen,
    close,
    bitcoinUrl,
    isReadingEnd,
    endReason,
    readEndAgain,
  ]);

  return {
    approverActions,
    // HACK -- Cat21: why the request takes no approval any more.
    endReason,
    isBroadcasting,
    isSubmitted,
    // HACK -- Cat21: what the screen says about the transaction it shows.
    shownFee:
      shown.kind === 'built' ? createMoney(shown.tx.fee, 'BTC') : (selectedFee?.txFee ?? null),
    droppedChange: shown.kind === 'built' ? shown.tx.droppedChange : 0,
    isChanged,
    isNotCovered,
  };
}
