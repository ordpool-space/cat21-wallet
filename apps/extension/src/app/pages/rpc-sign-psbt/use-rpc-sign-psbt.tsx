import { useNavigate } from 'react-router';

import { hexToBytes } from '@noble/hashes/utils';
import { bytesToHex } from '@stacks/common';
import { formatSatAmount } from 'ordpool-sdk/core';

import { finalizeWshDescriptorPsbt } from '@leather.io/bitcoin';
/* HACK -- Cat21: the error answers come from `requestAnswers`. Upstream:
import { RpcErrorCode, createRpcErrorResponse, createRpcSuccessResponse } from '@leather.io/rpc';
*/
import { createRpcSuccessResponse } from '@leather.io/rpc';
import { isError } from '@leather.io/utils';

/* HACK -- Cat21: `requestAnswers` answers only the requesting document. Upstream a6460b4d answers
 * with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { lateState, requestErrorState, resultOfError } from '@shared/cat21/outcome-unknown';
import { refusalForSite } from '@shared/cat21/send-refusals';
import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';
import { analytics } from '@shared/utils/analytics';

import { assertSignedForOwnWallet } from '@app/common/assert-signing-own-wallet';
// HACK -- Cat21: the amounts come from the SDK, in the unit of their size. Upstream:
// import { formatCurrency } from '@app/common/currency-formatter';
import { useSignedFor } from '@app/common/made-for';
import { queryClient } from '@app/common/persistence';
import { SignPsbtArgs } from '@app/common/psbt/requests';
import { useRpcSignPsbtParams } from '@app/common/psbt/use-psbt-request-params';
import { requestKeyOfPage } from '@app/common/request-key';
import { nothingSpent } from '@app/features/psbt-signer/coin-standing';
import { finalizeOpenInputs } from '@app/features/psbt-signer/existing-signature';
import { useAmountText, useValueText } from '@app/features/psbt-signer/hooks/use-amount-text';
// HACK -- Cat21: the window works out the amounts of a policy too. Upstream:
// import { useDescriptorPsbtDetails } from '@app/features/psbt-signer/hooks/use-descriptor-psbt-details';
import { useOpenRequest } from '@app/features/psbt-signer/hooks/use-open-request';
import { useOwnPublicKeys } from '@app/features/psbt-signer/hooks/use-own-public-keys';
import { usePsbtSigner } from '@app/features/psbt-signer/hooks/use-psbt-signer';
import { useRequestEnd } from '@app/features/psbt-signer/hooks/use-request-end';
import { useSigningNetwork } from '@app/features/psbt-signer/hooks/use-signing-network';
import { signingRequestOf } from '@app/features/psbt-signer/psbt-signing-plan';
import { type ApprovedRequest, requestAnswers } from '@app/features/psbt-signer/request-answers';
import { RequestClosedError } from '@app/features/psbt-signer/request-closed-error';
import { RequestEndedError } from '@app/features/psbt-signer/request-ended-error';
import type { SentAmounts } from '@app/features/psbt-signer/sent-amounts';
import { noSignatureState } from '@app/features/psbt-signer/signature-not-given';
import { nothingShown } from '@app/features/psbt-signer/signed-as-shown';
import { transactionToNote } from '@app/features/psbt-signer/transaction-to-note';
import { useBroadcastWithoutCoinRead } from '@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction';
import { useNoteTransaction } from '@app/query/bitcoin/transaction/use-send-transaction';
// HACK -- Cat21: see its use below.
import { accountUtxosQueryKeyHead } from '@app/query/bitcoin/utxos/utxos.query-key';
// HACK -- Cat21: the value in dollars comes from `useValueText`. Upstream also imports
// `useCalculateBitcoinFiatValue`.
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';
import { useSentFrom } from '@app/routes/hooks/use-send-result';
import { unlockOfWindow } from '@app/store/unlock-id';

import { useSignDescriptorPsbt } from './descriptor-psbt.hooks';

interface BroadcastSignedPsbtTxArgs {
  /* HACK -- Cat21: `null` when the page after sending names no amount. Upstream:
  addressNativeSegwitTotal: Money;
  addressTaprootTotal: Money;
  fee: Money;
  */
  sent: SentAmounts | null;
  tx: string;
  psbt: string;
  /** HACK -- Cat21: the wallet, account and network it is sent from. */
  of: string;
}

export function useRpcSignPsbt() {
  const navigate = useNavigate();
  const {
    allowedSighash,
    broadcast,
    descriptor,
    documentId,
    origin,
    psbtHex,
    requestId,
    signAtIndex,
    tabId,
  } = useRpcSignPsbtParams();
  const { signPsbt, getPsbtAsTransaction } = usePsbtSigner();
  const signDescriptorPsbt = useSignDescriptorPsbt();
  // HACK -- Cat21: a dialog closed while the coins are read signs nothing.
  const { isOpen, close } = useOpenRequest();
  // HACK -- Cat21: a request that ended is not approved again, also after a reload.
  const requestEnd = useRequestEnd();
  // HACK -- Cat21: `sent` comes from the window. Upstream:
  // const descriptorDetails = useDescriptorPsbtDetails(psbtHex ?? '', descriptor ?? '');
  /* HACK -- Cat21: no server hears of an address of the account for a request. What the inputs
     carry is looked up by their outpoints. Upstream:
  const { broadcastTx, isBroadcasting } = useBitcoinBroadcastTransaction();
  const { refetchUtxos } = useCurrentUtxos();
  */
  const { broadcastTx, isBroadcasting } = useBroadcastWithoutCoinRead();
  // HACK -- Cat21: for a transaction the site gets.
  const noteTransaction = useNoteTransaction();
  const keys = useOwnPublicKeys();
  // HACK -- Cat21: for the last look before the site gets a signature.
  const signedFor = useSignedFor();
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  // HACK -- Cat21: what the page after sending shows. Upstream:
  // const calculateBitcoinFiatValue = useCalculateBitcoinFiatValue();
  const amountText = useAmountText();
  const valueText = useValueText();
  // HACK -- Cat21: for the page of the result.
  const sentFrom = useSentFrom();
  // HACK -- Cat21: names the api that is asked after a window closed while sending.
  const { bitcoinUrl } = useSigningNetwork();

  if (!requestId || !psbtHex || !origin) throw new Error('Invalid params in useRpcSignPsbt');

  // HACK -- Cat21: what the site hears besides the signature, also when the window closes.
  const answers = requestAnswers({
    method: 'signPsbt',
    requestId,
    requestKey: requestKeyOfPage(),
    frame: { documentId, tabId },
  });

  /**
   * HACK -- Cat21: what the page after sending names, with the value in dollars when
   * there is one. A row without an amount is left out. The one at the top is what others get,
   * and the total where that is not known or nothing.
   */
  function amountsOfPage(sent: SentAmounts | null) {
    if (!sent) return {};
    const { total, parts } = sent;
    const main = parts?.sending || total;
    return {
      txValue: formatSatAmount(main),
      txFiatValue: valueText(main),
      txFiatValueSymbol: btcMarketData?.price.symbol ?? '',
      totalSpend: amountText(total),
      ...(parts && { sendingValue: amountText(parts.sending), fee: amountText(parts.fee) }),
    };
  }

  async function broadcastSignedPsbtTx(
    approved: ApprovedRequest,
    { sent, tx, psbt, of }: BroadcastSignedPsbtTxArgs
  ) {
    analytics.track('user_approved_sign_and_broadcast_psbt', {
      origin: origin || 'no_origin',
    });

    function successOf(txid: string) {
      if (!requestId) throw new Error('Invalid request id');
      return createRpcSuccessResponse('signPsbt', { id: requestId, result: { hex: psbt, txid } });
    }

    return await broadcastTx({
      tx,
      skipTaprootWarning: true,
      // HACK -- Cat21: the background knows that sending begins before the request leaves.
      onBeforeSending: () => approved.sending(tx, bitcoinUrl, successOf),
      async onSuccess(txid) {
        /* HACK -- Cat21: also recorded as answered. Upstream:
        if (!requestId) throw new Error('Invalid request id');

        void sendMessageToOriginatingFrame(
          { documentId, tabId },
          createRpcSuccessResponse('signPsbt', {
            id: requestId,
            result: { hex: psbt, txid },
          })
        );
        */
        await approved.succeed(successOf(txid));

        /* HACK -- Cat21: the stored coins are old now, and the next page that shows them reads
           them again. Upstream:
        await refetchUtxos();
        */
        void queryClient.invalidateQueries({
          queryKey: [accountUtxosQueryKeyHead],
          refetchType: 'none',
        });

        const psbtTxSummaryState = {
          /* HACK -- Cat21: see `amountsOfPage`. Upstream:
          fee: formatCurrency(fee, { preset: 'pad-decimals' }),
          sendingValue: formatCurrency(transferTotalAsMoney),
          totalSpend: formatCurrency(sumMoney([transferTotalAsMoney, fee])),
          txFiatValue: formatCurrency(calculateBitcoinFiatValue(transferTotalAsMoney)),
          txFiatValueSymbol: btcMarketData.price.symbol,
          txValue: formatCurrency(transferTotalAsMoney),
          */
          ...amountsOfPage(sent),
          txId: txid,
          txLink: {
            blockchain: 'bitcoin',
            txId: txid || '',
          },
        };

        // HACK -- Cat21: once the page of the request is gone, nobody has read the result.
        // Upstream: void navigate(RouteUrls.RpcSignPsbtSummary, { state: psbtTxSummaryState });
        void navigate(
          RouteUrls.RpcSignPsbtSummary,
          isOpen()
            ? { state: psbtTxSummaryState }
            : { replace: true, state: lateState({ result: 'sent', of, txid }) }
        );
      },
      async onError(e) {
        /* HACK -- Cat21: an open outcome is told as open, the answer is recorded, and it
         * carries no signature. Upstream:
        if (!requestId) throw new Error('Invalid request id');

        void sendMessageToOriginatingFrame(
          { documentId, tabId },
          createRpcErrorResponse('signPsbt', {
            id: requestId,
            error: {
              code: 4002,
              message: 'Failed to broadcast transaction',
              data: { hex: psbt },
            },
          })
        );
        */
        await approved.sendingFailed(tx, e);
        const told = refusalForSite(e);
        void navigate(RouteUrls.RequestError, {
          replace: true,
          /* HACK -- Cat21: a transaction that may be out is not called failed. Upstream:
          state: { message: isError(e) ? e.message : '', title: 'Failed to broadcast' },
          */
          state: isOpen()
            ? requestErrorState(e, isError(told) ? told.message : '', of)
            : lateState({ result: resultOfError(e), of }),
        });
      },
    });
  }

  // HACK -- Cat21: nothing was sent, which nobody has read once the page of the request is gone.
  function failedState(
    state: { message: string; title: string; isToReport?: boolean },
    of: string
  ) {
    return isOpen() || !broadcast ? state : lateState({ result: 'failed', of });
  }

  return {
    // HACK -- Cat21: the dialog refuses any other type. A descriptor allows the default types only.
    allowedSighash: descriptor ? undefined : allowedSighash,
    broadcast,
    descriptor,
    indexesToSign: signAtIndex,
    isBroadcasting,
    origin,
    psbtHex,
    requestEnd,
    // HACK -- Cat21: also takes the coins the dialog named. Upstream:
    // async onSignPsbt({ addressNativeSegwitTotal, addressTaprootTotal, fee }: SignPsbtArgs) {
    async onSignPsbt({
      approvedCoins = [],
      sent,
      shown = nothingShown,
      standing = nothingSpent,
      wait,
    }: SignPsbtArgs) {
      // HACK -- Cat21: the person cancelled already.
      if (!isOpen()) return;
      // HACK -- Cat21: read now, since the window may be switched while it is sent.
      const of = sentFrom();
      // HACK -- Cat21: a signature made in it goes to the site only while it lasts.
      const unlock = unlockOfWindow();
      // Descriptor signing adds the current account's partial signature for the
      // input(s) the descriptor locks. With broadcast requested, we additionally
      // try to satisfy the whole policy from what the PSBT already carries (other
      // signatures + relayed preimages) and broadcast; if it can't be fully
      // satisfied we fall back to returning the partially-signed PSBT for the
      // coordinator to complete.
      // HACK -- Cat21: after signing, `answers` has told the site, or keeps for it,
      // that nothing was sent.
      let isSigned = false;
      // HACK -- Cat21: the signer handed a signature out, also when the site gets none.
      let hasSignature = false;
      if (descriptor) {
        try {
          // HACK -- Cat21: a window closed from here on was closed after the approval.
          const approved = await answers.approve();
          const signedTx = await signDescriptorPsbt(psbtHex, descriptor, {
            coins: approvedCoins,
            shown,
            standing,
            isOpen,
            wait,
          });
          hasSignature = true;
          const signedPsbtHex = bytesToHex(signedTx.toPSBT());
          // HACK -- Cat21: worked out here, since a transaction the policy does not complete
          // goes to the site also when the wallet was to send it. Others may finish and send
          // what the site gets, so its coins are noted first.
          const rawTx = finalizeWshDescriptorPsbt({
            signedPsbt: signedTx.toPSBT(),
            preimagePsbt: hexToBytes(psbtHex),
            descriptor,
          });
          if (!broadcast || !rawTx) {
            const toNote = transactionToNote(signedTx, keys, () => rawTx);
            if (toNote) await noteTransaction(toNote, { mayShareUnclear: true });
            await assertSignedForOwnWallet(signedFor, unlock);
          }
          isSigned = true;

          if (broadcast) {
            // HACK -- Cat21: a window closed from here on was closed after signing.
            await approved.signedNotSent();
            /* HACK -- Cat21: worked out above. Upstream:
            const rawTx = finalizeWshDescriptorPsbt({
              signedPsbt: signedTx.toPSBT(),
              preimagePsbt: hexToBytes(psbtHex),
              descriptor,
            });
            */
            if (rawTx) {
              /* HACK -- Cat21: the window worked out what leaves the policy. Upstream:
              const destinations = descriptorDetails?.destinations ?? [];
              const amountSentFromPolicy = destinations.length
                ? sumMoney(destinations.map(destination => destination.value))
                : createMoney(0, 'BTC');

              await broadcastSignedPsbtTx({
                addressNativeSegwitTotal: amountSentFromPolicy,
                addressTaprootTotal: createMoney(0, 'BTC'),
                fee: descriptorDetails?.fee ?? createMoney(0, 'BTC'),
              */
              await broadcastSignedPsbtTx(approved, {
                sent: sent ?? null,
                tx: rawTx,
                psbt: signedPsbtHex,
                of,
              });
              return;
            }
          }

          /* HACK -- Cat21: also recorded as answered. Upstream:
          void sendMessageToOriginatingFrame(
            { documentId, tabId },
            createRpcSuccessResponse('signPsbt', {
              id: requestId,
              result: { hex: signedPsbtHex },
            })
          );
          */
          await approved.succeed(
            createRpcSuccessResponse('signPsbt', { id: requestId, result: { hex: signedPsbtHex } })
          );
          closeWindow();
          return;
        } catch (e) {
          // HACK -- Cat21: the closed request has its answer already.
          if (e instanceof RequestClosedError) return;
          // HACK -- Cat21: and so has a request that ended before; the dialog says so.
          if (e instanceof RequestEndedError) return requestEnd.readAgain();
          /* HACK -- Cat21: one answer for every refusal of the wallet. Upstream:
          void sendMessageToOriginatingFrame(
            { documentId, tabId },
            createRpcErrorResponse('signPsbt', {
              id: requestId,
              error: {
                code: RpcErrorCode.INVALID_REQUEST,
                message: RpcErrorMessage.UnsignedTransaction,
              },
            })
          );
          */
          if (!isSigned) await answers.refuse();
          return navigate(RouteUrls.RequestError, {
            replace: true,
            // HACK -- Cat21: a dropped signature is told as one. Upstream:
            // state: { message: isError(e) ? e.message : '', title: 'Failed to sign' },
            state: failedState(noSignatureState(e, { hasSignature }), of),
          });
        }
      }

      const tx = getPsbtAsTransaction(psbtHex);

      try {
        // HACK -- Cat21: a window closed from here on was closed after the approval.
        const approved = await answers.approve();
        // HACK -- Cat21: an input to sign may use defaultAllowedSighashTypes and the
        // request's allowedSighash. The dialog refuses a request with any other type
        // before Confirm (`planPsbtSigning`), and the signer works from the same plan.
        const signedTx = await signPsbt({
          allowedSighash,
          tx,
          // HACK -- Cat21: the signer works out the inputs to sign. Upstream:
          // signingConfig: getDefaultSigningConfig(hexToBytes(psbtHex), signAtIndex),
          approval: { coins: approvedCoins, shown, standing, isOpen, wait },
          request: signingRequestOf(signAtIndex),
        });
        hasSignature = true;

        // HACK -- Cat21: others may finish and send it, so its coins are noted first.
        const toNote = broadcast ? null : transactionToNote(signedTx, keys);
        if (toNote) await noteTransaction(toNote, { mayShareUnclear: true });
        if (!broadcast) await assertSignedForOwnWallet(signedFor, unlock);
        isSigned = true;
        const psbt = signedTx.toPSBT();

        if (!broadcast) {
          /* HACK -- Cat21: also recorded as answered. Upstream:
          void sendMessageToOriginatingFrame(
            { documentId, tabId },
            createRpcSuccessResponse('signPsbt', {
              id: requestId,
              result: { hex: bytesToHex(psbt) },
            })
          );
          */
          await approved.succeed(
            createRpcSuccessResponse('signPsbt', {
              id: requestId,
              result: { hex: bytesToHex(psbt) },
            })
          );
          closeWindow();
          return;
        }

        // HACK -- Cat21: a window closed from here on was closed after signing.
        await approved.signedNotSent();

        // Optional args are handled here bc we support two request apis,
        // but we only support broadcasting using the rpc request method
        // HACK -- Cat21: upstream: if (broadcast && addressNativeSegwitTotal && addressTaprootTotal && fee) {
        if (broadcast && sent !== undefined) {
          try {
            // HACK -- Cat21: an input can come final already. Upstream: signedTx.finalize();
            finalizeOpenInputs(signedTx);

            await broadcastSignedPsbtTx(approved, {
              sent,
              tx: signedTx.hex,
              psbt: bytesToHex(psbt),
              of,
            });
          } catch (e) {
            return navigate(RouteUrls.RequestError, {
              replace: true,
              state: failedState(
                { message: isError(e) ? e.message : '', title: 'Failed to finalize tx' },
                of
              ),
            });
          }

          return;
        }
      } catch (e) {
        // HACK -- Cat21: the closed request has its answer already.
        if (e instanceof RequestClosedError) return;
        // HACK -- Cat21: and so has a request that ended before; the dialog says so.
        if (e instanceof RequestEndedError) return requestEnd.readAgain();
        // HACK -- Cat21: the site hears of a refusal at once.
        if (!isSigned) await answers.refuse();
        return navigate(RouteUrls.RequestError, {
          replace: true,
          // HACK -- Cat21: a dropped signature is told as one. Upstream:
          // state: { message: isError(e) ? e.message : '', title: 'Failed to sign' },
          state: failedState(noSignatureState(e, { hasSignature }), of),
        });
      }
    },
    // HACK -- Cat21: the dialog refuses the request, or no longer does.
    onRefusalShown: answers.showRefusal,
    // HACK -- Cat21: also takes whether the dialog refuses the request. Upstream:
    // onCancel() {
    async onCancel({ isRefused }: { isRefused: boolean } = { isRefused: false }) {
      // HACK -- Cat21: the site has its answer, or the background keeps it.
      if (!isOpen() || requestEnd.reason !== null) return closeWindow();
      // HACK -- Cat21: nothing is signed any more.
      close();
      // HACK -- Cat21: an earlier page of the request may have its answer, which only the
      // storage knows. The background reads it as the window closes, and gives the one answer.
      if (requestEnd.isReading) return closeWindow();
      // HACK -- Cat21: a refusal is the wallet's answer, not the person's.
      if (isRefused) {
        await answers.refuse();
        closeWindow();
        return requestEnd.readAgain();
      }
      /* HACK -- Cat21: also recorded as answered. Upstream:
      void sendMessageToOriginatingFrame(
        { documentId, tabId },
        createRpcErrorResponse('signPsbt', {
          id: requestId,
          error: {
            code: RpcErrorCode.USER_REJECTION,
            message: 'User rejected signing PSBT request',
          },
        })
      );
      */
      await answers.reject('User rejected signing PSBT request');
      closeWindow();
      return requestEnd.readAgain();
    },
  };
}
