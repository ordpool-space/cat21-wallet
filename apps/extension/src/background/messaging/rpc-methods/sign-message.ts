import { isSupportedMessageSigningPaymentType } from '@leather.io/bitcoin';
import {
  type PaymentTypes,
  RpcErrorCode,
  createRpcErrorResponse,
  signMessage,
} from '@leather.io/rpc';
import { isDefined, isUndefined } from '@leather.io/utils';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { RouteUrls } from '@shared/route-urls';
import {
  getRpcSignMessageParamErrors,
  validateRpcSignMessageParams,
} from '@shared/rpc/methods/sign-message';

import { trackRpcRequestError, trackRpcRequestSuccess } from '../rpc-helpers';
import { defineRpcRequestHandler } from '../rpc-message-handler';
import {
  RequestParams,
  createConnectingAppSearchParamsWithLastKnownAccount,
  getOriginatingFrameFromPort,
  openRequestWindow,
  sendErrorResponseOnUserPopupClose,
} from '../rpc-request-utils';

export const signMessageHandler = defineRpcRequestHandler(
  signMessage.method,
  async (request, port) => {
    if (isUndefined(request.params)) {
      void trackRpcRequestError({ endpoint: 'signMessage', error: 'Undefined parameters' });
      void sendMessageToOriginatingFrame(
        getOriginatingFrameFromPort(port),
        createRpcErrorResponse('signMessage', {
          id: request.id,
          error: { code: RpcErrorCode.INVALID_REQUEST, message: 'Parameters undefined' },
        })
      );
      return;
    }

    if (!validateRpcSignMessageParams(request.params)) {
      void trackRpcRequestError({ endpoint: 'signMessage', error: 'Invalid parameters' });

      void sendMessageToOriginatingFrame(
        getOriginatingFrameFromPort(port),
        createRpcErrorResponse('signMessage', {
          id: request.id,
          error: {
            code: RpcErrorCode.INVALID_PARAMS,
            message: getRpcSignMessageParamErrors(request.params),
          },
        })
      );
      return;
    }

    const paymentType: Extract<'p2tr' | 'p2wpkh', PaymentTypes> =
      (request.params as any).paymentType ?? 'p2wpkh';

    if (!isSupportedMessageSigningPaymentType(paymentType)) {
      void trackRpcRequestError({ endpoint: 'signMessage', error: 'Unsupported payment type' });

      void sendMessageToOriginatingFrame(
        getOriginatingFrameFromPort(port),
        createRpcErrorResponse('signMessage', {
          id: request.id,
          error: {
            code: RpcErrorCode.INVALID_PARAMS,
            // HACK -- Cat21: "this wallet", where upstream names itself.
            message:
              'Unsupported payment type. This wallet only supports signing messages for Native Segwit (p2wpkh) and Taproot (p2tr) addresses.',
          },
        })
      );
      return;
    }

    void trackRpcRequestSuccess({ endpoint: request.method });

    const requestParams: RequestParams = [
      ['message', request.params.message],
      ['network', (request.params as any).network ?? 'mainnet'],
      ['paymentType', paymentType],
      ['requestId', request.id],
    ];

    if (isDefined((request.params as any).account)) {
      requestParams.push(['accountIndex', (request.params as any).account.toString()]);
    }

    const { documentId, origin, urlParams, tabId } =
      await createConnectingAppSearchParamsWithLastKnownAccount(port, requestParams);
    /* HACK -- Cat21: the site is told when the browser opens no window. Upstream:
    const { id } = await triggerRequestPopupWindowOpen(RouteUrls.RpcSignBip322Message, urlParams); */
    const id = await openRequestWindow({
      path: RouteUrls.RpcSignBip322Message,
      urlParams,
      documentId,
      tabId,
      request,
    });
    if (id === null) return;

    sendErrorResponseOnUserPopupClose({ documentId, origin, tabId, id, request });
  }
);
