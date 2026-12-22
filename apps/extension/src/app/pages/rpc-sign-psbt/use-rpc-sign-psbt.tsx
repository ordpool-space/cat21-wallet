import { useNavigate } from 'react-router';

import { hexToBytes } from '@noble/hashes/utils';
import { bytesToHex } from '@stacks/common';

import { finalizeWshDescriptorPsbt } from '@leather.io/bitcoin';
import type { Money } from '@leather.io/models';
import { RpcErrorCode, createRpcErrorResponse, createRpcSuccessResponse } from '@leather.io/rpc';
import { createMoney, isError, sumMoney } from '@leather.io/utils';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { RouteUrls } from '@shared/route-urls';
import { RpcErrorMessage } from '@shared/rpc/methods/validation.utils';
import { closeWindow } from '@shared/utils';
import { analytics } from '@shared/utils/analytics';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the fiat half, empty when no price is known.
import { formatFiat } from '@app/common/fiat-value';
import { SignPsbtArgs } from '@app/common/psbt/requests';
import { useRpcSignPsbtParams } from '@app/common/psbt/use-psbt-request-params';
import { useDescriptorPsbtDetails } from '@app/features/psbt-signer/hooks/use-descriptor-psbt-details';
import { useOpenRequest } from '@app/features/psbt-signer/hooks/use-open-request';
import { usePsbtSigner } from '@app/features/psbt-signer/hooks/use-psbt-signer';
import { signingRequestOf } from '@app/features/psbt-signer/psbt-signing-plan';
import { RequestClosedError } from '@app/features/psbt-signer/request-closed-error';
import { useBitcoinBroadcastTransaction } from '@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction';
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import {
  useCalculateBitcoinFiatValue,
  useCryptoCurrencyMarketDataMeanAverage,
} from '@app/query/common/market-data/market-data.hooks';

import { useSignDescriptorPsbt } from './descriptor-psbt.hooks';

interface BroadcastSignedPsbtTxArgs {
  addressNativeSegwitTotal: Money;
  addressTaprootTotal: Money;
  fee: Money;
  tx: string;
  psbt: string;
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
  const descriptorDetails = useDescriptorPsbtDetails(psbtHex ?? '', descriptor ?? '');
  const { broadcastTx, isBroadcasting } = useBitcoinBroadcastTransaction();
  const { refetchUtxos } = useCurrentUtxos();
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const calculateBitcoinFiatValue = useCalculateBitcoinFiatValue();

  if (!requestId || !psbtHex || !origin) throw new Error('Invalid params in useRpcSignPsbt');

  async function broadcastSignedPsbtTx({
    addressNativeSegwitTotal,
    addressTaprootTotal,
    fee,
    tx,
    psbt,
  }: BroadcastSignedPsbtTxArgs) {
    analytics.track('user_approved_sign_and_broadcast_psbt', {
      origin: origin || 'no_origin',
    });

    const transferTotalAsMoney = sumMoney([addressNativeSegwitTotal, addressTaprootTotal]);

    return await broadcastTx({
      tx,
      skipTaprootWarning: true,
      async onSuccess(txid) {
        if (!requestId) throw new Error('Invalid request id');

        void sendMessageToOriginatingFrame(
          { documentId, tabId },
          createRpcSuccessResponse('signPsbt', {
            id: requestId,
            result: { hex: psbt, txid },
          })
        );

        await refetchUtxos();

        const psbtTxSummaryState = {
          fee: formatCurrency(fee, { preset: 'pad-decimals' }),
          sendingValue: formatCurrency(transferTotalAsMoney),
          totalSpend: formatCurrency(sumMoney([transferTotalAsMoney, fee])),
          /* HACK -- Cat21: no fiat value (and no symbol) when no price is
             known. Upstream:
          txFiatValue: formatCurrency(calculateBitcoinFiatValue(transferTotalAsMoney)),
          txFiatValueSymbol: btcMarketData.price.symbol,
          */
          txFiatValue: formatFiat(calculateBitcoinFiatValue(transferTotalAsMoney)),
          txFiatValueSymbol: btcMarketData?.price.symbol ?? '',
          txId: txid,
          txLink: {
            blockchain: 'bitcoin',
            txId: txid || '',
          },
          txValue: formatCurrency(transferTotalAsMoney),
        };

        void navigate(RouteUrls.RpcSignPsbtSummary, { state: psbtTxSummaryState });
      },
      onError(e) {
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
        void navigate(RouteUrls.RequestError, {
          state: { message: isError(e) ? e.message : '', title: 'Failed to broadcast' },
        });
      },
    });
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
    // HACK -- Cat21: also takes the coins the dialog named. Upstream:
    // async onSignPsbt({ addressNativeSegwitTotal, addressTaprootTotal, fee }: SignPsbtArgs) {
    async onSignPsbt({
      addressNativeSegwitTotal,
      addressTaprootTotal,
      approvedCoins = [],
      fee,
    }: SignPsbtArgs) {
      // Descriptor signing adds the current account's partial signature for the
      // input(s) the descriptor locks. With broadcast requested, we additionally
      // try to satisfy the whole policy from what the PSBT already carries (other
      // signatures + relayed preimages) and broadcast; if it can't be fully
      // satisfied we fall back to returning the partially-signed PSBT for the
      // coordinator to complete.
      if (descriptor) {
        try {
          const signedTx = await signDescriptorPsbt(psbtHex, descriptor, {
            coins: approvedCoins,
            isOpen,
          });
          const signedPsbtHex = bytesToHex(signedTx.toPSBT());

          if (broadcast) {
            const rawTx = finalizeWshDescriptorPsbt({
              signedPsbt: signedTx.toPSBT(),
              preimagePsbt: hexToBytes(psbtHex),
              descriptor,
            });
            if (rawTx) {
              const destinations = descriptorDetails?.destinations ?? [];
              const amountSentFromPolicy = destinations.length
                ? sumMoney(destinations.map(destination => destination.value))
                : createMoney(0, 'BTC');

              await broadcastSignedPsbtTx({
                addressNativeSegwitTotal: amountSentFromPolicy,
                addressTaprootTotal: createMoney(0, 'BTC'),
                fee: descriptorDetails?.fee ?? createMoney(0, 'BTC'),
                tx: rawTx,
                psbt: signedPsbtHex,
              });
              return;
            }
          }

          void sendMessageToOriginatingFrame(
            { documentId, tabId },
            createRpcSuccessResponse('signPsbt', {
              id: requestId,
              result: { hex: signedPsbtHex },
            })
          );
          closeWindow();
          return;
        } catch (e) {
          // HACK -- Cat21: the closed request has its answer already.
          if (e instanceof RequestClosedError) return;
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
          return navigate(RouteUrls.RequestError, {
            state: { message: isError(e) ? e.message : '', title: 'Failed to sign' },
          });
        }
      }

      const tx = getPsbtAsTransaction(psbtHex);

      try {
        // The signer restricts each input to defaultAllowedSighashTypes plus the
        // request's allowedSighash and refuses the request for any other sighash,
        // so a disallowed type can never be signed. TODO(B1-3): port upstream's
        // getInputsToSignWithDisallowedSighash pre-check (rejectDisallowedSighash
        // in rpc-sign-psbt.tsx) for a clean upfront reject instead of a
        // finalize-time failure.
        const signedTx = await signPsbt({
          allowedSighash,
          tx,
          // HACK -- Cat21: the signer works out the inputs to sign. Upstream:
          // signingConfig: getDefaultSigningConfig(hexToBytes(psbtHex), signAtIndex),
          approval: { coins: approvedCoins, isOpen },
          request: signingRequestOf(signAtIndex),
        });

        const psbt = signedTx.toPSBT();

        if (!broadcast) {
          void sendMessageToOriginatingFrame(
            { documentId, tabId },
            createRpcSuccessResponse('signPsbt', {
              id: requestId,
              result: { hex: bytesToHex(psbt) },
            })
          );
          closeWindow();
          return;
        }

        // Optional args are handled here bc we support two request apis,
        // but we only support broadcasting using the rpc request method
        if (broadcast && addressNativeSegwitTotal && addressTaprootTotal && fee) {
          try {
            signedTx.finalize();

            await broadcastSignedPsbtTx({
              addressNativeSegwitTotal,
              addressTaprootTotal,
              fee,
              tx: signedTx.hex,
              psbt: bytesToHex(psbt),
            });
          } catch (e) {
            return navigate(RouteUrls.RequestError, {
              state: {
                message: isError(e) ? e.message : '',
                title: 'Failed to finalize tx',
              },
            });
          }

          return;
        }
      } catch (e) {
        // HACK -- Cat21: the closed request has its answer already.
        if (e instanceof RequestClosedError) return;
        return navigate(RouteUrls.RequestError, {
          state: { message: isError(e) ? e.message : '', title: 'Failed to sign' },
        });
      }
    },
    onCancel() {
      // HACK -- Cat21: a read of the coins under way ends in no signature.
      close();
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
      closeWindow();
    },
  };
}
