// HACK -- Cat21: with `useEffect` for the log and `useId` for the sentence beside "Approve".
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import * as btc from '@scure/btc-signer';
import { describeTxFailure } from 'ordpool-sdk/core';

import { getPsbtTxInputs } from '@leather.io/bitcoin';
import { createRpcSuccessResponse } from '@leather.io/rpc';
// HACK -- Cat21: with `createMoney` for the shown fee.
import { createMoney, delay } from '@leather.io/utils';

// HACK -- Cat21: what the page after a send is opened with.
import { errorPageState, lateState, resultOfError } from '@shared/cat21/outcome-unknown';
import { refusalForSite } from '@shared/cat21/send-refusals';
import { logger } from '@shared/logger';
import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: a window that holds "Approve" opens by itself.
import { useReadAgainWhileHeld } from '@app/common/hooks/use-read-again-while-held';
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
// HACK -- Cat21: the transaction on the screen is the one "Approve" signs.
import { rateOfChoice } from '@app/features/shown-fee/fee-choice';
import { approvalStep, buildTransaction } from '@app/features/shown-fee/shown-transaction';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';
import { useSeen } from '@app/features/shown-fee/use-seen';
import {
  isCurrent,
  useCurrentFeeRates,
  useFeeRatesAtClick,
  useIsCurrent,
} from '@app/query/bitcoin/fees/current-fee-rates';
import { useBitcoinBroadcastTransaction } from '@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction';
import { useCheckTaprootUtxos } from '@app/query/bitcoin/transaction/use-check-taproot-utxos';
// HACK -- Cat21: an earlier transaction may have been sent.
import { useEarlierTries } from '@app/query/bitcoin/transaction/use-earlier-tries';
// HACK -- Cat21: whether a coin of the shown transaction was signed for before.
import { useSignedBefore } from '@app/query/bitcoin/utxos/use-signed-before';
import { useSentFrom } from '@app/routes/hooks/use-send-result';
import { useSignBitcoinTx } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';

import { buildFailureOf } from './build-failure';
import { useRpcSendTransferContext } from './rpc-send-transfer.context';
// HACK -- Cat21: what is on the screen.
import { type ShownSend, choiceOf } from './shown-send';

// HACK -- Cat21: how far a transaction is, which an error itself does not say.
type Progress = 'unsigned' | 'signing' | 'signed' | 'sending';
/**
 * The headings of the error page where it is certain that nothing left the
 * wallet. A signer that fails may have signed, so only a transaction that did
 * not reach it is said to be unsigned. Once sending began the network may have
 * the transaction, and the page keeps its own headings.
 */
const headingsAt: Partial<Record<Progress, { title: string; body: string }>> = {
  unsigned: { title: 'Nothing was sent', body: 'The transaction was not signed.' },
  signing: { title: 'Nothing was sent', body: '' },
  signed: { title: 'Nothing was sent', body: '' },
};

interface ShownBeside {
  /** What the page says of the coins it keeps out (`keptOutText`). */
  keptOut: string;
}

/** What ordpool-sdk calls a failed sending, such as `fee-below-relay-minimum`. */
function failureKindOf(error: unknown) {
  return error instanceof Error ? describeTxFailure(error.message).code : 'unknown';
}

/* HACK -- Cat21: with what the page shows besides the transaction. Upstream:
export function useRpcSendTransferActions() {
*/
export function useRpcSendTransferActions({ keptOut }: ShownBeside) {
  /* HACK -- Cat21: with what a new calculation needs. Upstream:
  const { availableBalance, selectedFee } = useFeeEditorContext();
  */
  const { availableBalance, fees, selectedFee, onSetSelectedFee } = useFeeEditorContext();
  const { rates: currentRates } = useCurrentFeeRates({ enabled: true });
  const { peek, readNow } = useFeeRatesAtClick();
  const { amount, documentId, isLoadingBalance, kept, recipients, requestId, tabId, utxos } =
    useRpcSendTransferContext();
  // HACK -- Cat21: for the page of the result.
  const sentFrom = useSentFrom();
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
     route, so a new choice opens it again). The window holds it while the coins
     are checked again. "Approve" builds it once more and signs only when it is
     the same one (`approvalStep`). */
  const buildAt = useCallback(
    (feeRate: number) => buildTransaction(() => generateTx({ amount, recipients }, feeRate, utxos)),
    [generateTx, amount, recipients, utxos]
  );
  const [shown, setShownState] = useState(() =>
    kept.shown?.choice === selectedFee ? kept.shown : firstShown()
  );
  const setShown = useCallback(
    (next: ShownSend) => {
      kept.shown = next;
      setShownState(next);
    },
    [kept]
  );
  /* A build that failed holds "Approve": there is no fee to show. For a cause
     that passes it is tried again every 15 seconds and at "Try again". */
  const failure = shown.transaction.kind === 'failed' ? shown.transaction : null;
  const isBuildFailed = failure !== null;
  const buildFailure = failure && buildFailureOf(failure.error);
  useEffect(() => {
    if (failure) logger.error('The transaction could not be built', failure.error);
  }, [failure]);
  function buildAgain() {
    setShown(firstShown());
  }
  useReadAgainWhileHeld(buildFailure?.isPassing === true, () => Promise.resolve(buildAgain()));
  /* With no transaction to show, other coins are tried as they arrive. State
     adjusted during render, React's pattern for a changed input. */
  const coins = utxos.map(({ txid, vout }) => `${txid}:${vout}`).join();
  if (shown.transaction.kind !== 'built' && shown.coins !== coins)
    setShown({ ...shown, coins, transaction: buildAt(shown.rate) });
  const isNotCovered = shown.transaction.kind === 'not-covered';
  const isWithoutTransaction = !isBroadcasting && !isSubmitted && isNotCovered;
  const signedBefore = useSignedBefore(
    shown.transaction.kind === 'built'
      ? shown.transaction.tx.inputs.map(({ txid, vout }) => `${txid}:${vout}`)
      : []
  );
  /* The person is asked, the site is not told: "Approve" waits, and everything the site
     hears starts with it. A request takes one approval, so the tick is for one signature. */
  const earlierPayment = useEarlierTries({
    recipients: recipients.map(({ address }) => address),
    next: 'payment',
    isPaused: isBroadcasting || isSubmitted,
  });
  // A valid fee needs no present rates.
  const isShownFeeValid = useIsCurrent(shown.calculatedAt);
  const isWaitingForRates = currentRates == null && !isShownFeeValid;

  /* The end of the page has to be in the window once for this transaction and these
     kept-out coins. While something else keeps "Approve" off, that is what the page says. */
  const {
    setEnd,
    setContent,
    setBar,
    isSeen,
    isToScroll: isEndBelow,
  } = useSeen(
    shown.transaction.kind === 'built' && !signedBefore.isReading && !earlierPayment.isReading
      ? textOfShown([
          shown.transaction.tx.hex,
          signedBefore.isSigned,
          earlierPayment.found,
          keptOut,
        ])
      : null
  );
  const isHeldBack =
    isReadingEnd ||
    endReason !== null ||
    isWaitingForRates ||
    isBuildFailed ||
    signedBefore.isReading ||
    earlierPayment.holdsSend;
  const endId = useId();

  function firstShown(): ShownSend {
    const rates = peek();
    const rate = rates && rateOfChoice(choiceOf(selectedFee), rates);
    const first = {
      choice: selectedFee,
      rate: rate ?? selectedFee.feeRate ?? 0,
      coins: utxos.map(({ txid, vout }) => `${txid}:${vout}`).join(),
      calculatedAt: rate == null ? null : Date.now(),
      change: null,
    };
    const next = { ...first, transaction: buildAt(first.rate) };
    kept.shown = next;
    return next;
  }

  const isInsufficientBalance = availableBalance.amount.isLessThan(amount.amount);
  // HACK -- Cat21: "Approve" is there and waits for nothing but the end of the page.
  const isToScroll =
    isEndBelow &&
    !isHeldBack &&
    !isLoadingBalance &&
    !isInsufficientBalance &&
    !isWithoutTransaction &&
    !isBroadcasting &&
    !isSubmitted;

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
      // HACK -- Cat21: what the error page and the site are told depends on it.
      let progress: Progress = 'unsigned';
      let txid: string | undefined;
      // HACK -- Cat21: read now, since the window may be switched while it is sent.
      const of = sentFrom();
      /* HACK -- Cat21: a valid fee needs no present rates; after that nothing is
         approved with rates that are too old. */
      const isValid = shown.calculatedAt != null && isCurrent(shown.calculatedAt);
      const rates = readNow();
      if (rates == null && !isValid) return;
      /* HACK -- Cat21: what is shown anew has the present rate of the choice; a
         typed rate above its bound counts as not chosen, which is the standard
         option. Without present rates it keeps its rate and its age. */
      const chosenRate = rates ? rateOfChoice(choiceOf(shown.choice), rates) : shown.rate;
      const rate = chosenRate ?? rates?.standard.rate ?? shown.rate;
      const choice = chosenRate == null ? fees.standard : shown.choice;
      const calculatedAt = rates ? Date.now() : shown.calculatedAt;
      // HACK -- Cat21: a transaction the person has not seen is shown, not signed.
      const approval = approvalStep({
        shown: shown.transaction,
        shownRate: shown.rate,
        rate,
        isValid,
        buildAt,
      });
      if (approval.step === 'show') {
        const { next, change } = approval;
        setShown({
          choice,
          rate,
          coins,
          calculatedAt,
          transaction: next,
          change: next.kind === 'built' ? change : null,
        });
        if (choice !== shown.choice) onSetSelectedFee(choice);
        return;
      }
      if (!isValid) setShown({ ...shown, choice, rate, coins, calculatedAt });

      setIsBroadcasting(true);

      function onError(e: unknown, cause = e) {
        setIsBroadcasting(false);
        /* HACK -- Cat21: the error as it came, not in the words for the site, and what
           ordpool-sdk calls it. The stored log keeps only its kind. Upstream:
        logger.error('Error broadcasting tx', e);
        */
        logger.error('Error broadcasting tx', cause, { kind: failureKindOf(cause) });
        void navigate(RouteUrls.SendBtcError, {
          // HACK -- Cat21: the way back does not lead to the request.
          replace: true,
          // HACK -- Cat21: once the page of the request is gone, nobody has read the result.
          state: isOpen()
            ? {
                // HACK -- Cat21: with whether the outcome is unknown. Upstream: error: e,
                ...errorPageState(e, of),
                // HACK -- Cat21: what is certain about the transaction.
                ...headingsAt[progress],
              }
            : lateState({
                result: progress === 'sending' ? resultOfError(cause) : 'failed',
                of,
                txid,
              }),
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

        progress = 'signing';
        const tx = await signTransaction(resp.psbt, resp.signingConfig);

        // HACK -- Cat21: a window closed from here on was closed after signing.
        progress = 'signed';
        await approved.signedNotSent();

        tx.finalize();
        txid = tx.id;

        progress = 'sending';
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
            onError(refusalForSite(e), e);
          },
        });
      } catch (error) {
        // HACK -- Cat21: the closed request has its answer already.
        if (error instanceof RequestClosedError) return;
        // HACK -- Cat21: and so has a request that ended before; the dialog says so.
        if (error instanceof RequestEndedError) return readEndAgain();
        // HACK -- Cat21: the site hears of a refusal at once; after signing, `answers`
        // has told it, or keeps for it, that nothing was sent.
        if (progress === 'unsigned' || progress === 'signing') await answers.refuse();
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
      // HACK -- Cat21: the request can be refused as long as nothing is approved.
      isCancelKept: !isBroadcasting && !isSubmitted,
      isBroadcasting,
      isSubmitted,
      // HACK -- Cat21: a request that ended is not approved again, none while it
      // waits for fee rates, for its transaction, for what is known of its coins and of an
      // earlier transaction, or until the end of the page was in the window.
      isApproveOff: isHeldBack || !isSeen,
      approveDescribedBy: isToScroll ? endId : undefined,
      // HACK -- Cat21: a press meant for what was there before does not approve.
      shown: textOfShown([
        shown.transaction.kind === 'built' ? shown.transaction.tx.hex : null,
        signedBefore.isSigned,
        earlierPayment.found,
      ]),
      onCancel,
      onApprove,
    });
  }, [
    isLoadingBalance,
    isInsufficientBalance,
    isWithoutTransaction,
    isHeldBack,
    isSeen,
    isToScroll,
    endId,
    signedBefore.isSigned,
    earlierPayment.found,
    isBroadcasting,
    isSubmitted,
    navigate,
    shown,
    setShown,
    buildAt,
    coins,
    fees.standard,
    onSetSelectedFee,
    readNow,
    amount,
    documentId,
    signTransaction,
    assertPickedCoinsOnNetwork,
    checkIfInputsIncludeTaproot,
    broadcastTx,
    sentFrom,
    tabId,
    requestId,
    run,
    isStarted,
    isOpen,
    close,
    bitcoinUrl,
    readEndAgain,
  ]);

  const shownTx = shown.transaction.kind === 'built' ? shown.transaction.tx : null;
  return {
    approverActions,
    // HACK -- Cat21: why the request takes no approval any more.
    endReason,
    isBroadcasting,
    isSubmitted,
    // HACK -- Cat21: what the screen says about the transaction it shows.
    shownFee: shownTx ? createMoney(shownTx.fee, 'BTC') : null,
    shownRate: shown.rate,
    droppedChange: shownTx?.droppedChange ?? 0,
    change: shown.change,
    isWaitingForRates,
    isNotCovered,
    // HACK -- Cat21: why there is no fee; missing rates are said by themselves.
    buildFailure: isWaitingForRates ? null : buildFailure,
    buildAgain,
    isSignedBefore: signedBefore.isSigned,
    // HACK -- Cat21: for the end of the page (`useSeen`) and the sentence about it.
    setEnd,
    setContent,
    setBar,
    isToScroll,
    endId,
    earlierPayment,
  };
}
