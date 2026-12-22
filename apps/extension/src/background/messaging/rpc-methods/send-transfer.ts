import {
  RpcErrorCode,
  type RpcSendTransferLegacyParams,
  type RpcSendTransferParams,
  createRpcErrorResponse,
  sendTransfer,
} from '@leather.io/rpc';
import { isDefined, isUndefined } from '@leather.io/utils';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { RouteUrls } from '@shared/route-urls';
import {
  convertRpcSendTransferLegacyParamsToNew,
  defaultRpcSendTransferNetwork,
  getRpcSendTransferParamErrors,
  validateRpcSendTransferLegacyParams,
  validateRpcSendTransferParams,
} from '@shared/rpc/methods/send-transfer';

import { trackRpcRequestError, trackRpcRequestSuccess } from '../rpc-helpers';
import { defineRpcRequestHandler } from '../rpc-message-handler';
import {
  RequestParams,
  createConnectingAppSearchParamsWithLastKnownAccount,
  getOriginatingFrameFromPort,
  openRequestToApprove,
} from '../rpc-request-utils';

export const sendTransferHandler = defineRpcRequestHandler(
  sendTransfer.method,
  async (request, port) => {
    if (isUndefined(request.params)) {
      void trackRpcRequestError({ endpoint: 'sendTransfer', error: 'Undefined parameters' });

      void sendMessageToOriginatingFrame(
        getOriginatingFrameFromPort(port),
        createRpcErrorResponse('sendTransfer', {
          id: request.id,
          error: { code: RpcErrorCode.INVALID_REQUEST, message: 'Parameters undefined' },
        })
      );
      return;
    }

    // Legacy params support for backward compatibility
    const params = validateRpcSendTransferLegacyParams(request.params)
      ? convertRpcSendTransferLegacyParamsToNew(request.params as RpcSendTransferLegacyParams)
      : (request.params as RpcSendTransferParams);

    if (!validateRpcSendTransferParams(params)) {
      void trackRpcRequestError({ endpoint: 'sendTransfer', error: 'Invalid parameters' });

      void sendMessageToOriginatingFrame(
        getOriginatingFrameFromPort(port),
        createRpcErrorResponse('sendTransfer', {
          id: request.id,
          error: {
            code: RpcErrorCode.INVALID_PARAMS,
            message: getRpcSendTransferParamErrors(params),
          },
        })
      );
      return;
    }

    void trackRpcRequestSuccess({ endpoint: request.method });

    const recipients: [string, string][] = params.recipients.map(({ address }) => [
      'recipient',
      address,
    ]);
    const amounts: [string, string][] = params.recipients.map(({ amount }) => ['amount', amount]);

    const requestParams: RequestParams = [
      ...recipients,
      ...amounts,
      ['network', params.network ?? defaultRpcSendTransferNetwork],
      ['requestId', request.id],
    ];

    /* HACK -- Cat21: account 0 is an account like any other, so it is passed
       on (as signPsbt does). Upstream:
    if (params.account) {
      requestParams.push(['accountIndex', params.account.toString()]);
    }
    */
    if (isDefined(params.account)) {
      requestParams.push(['accountIndex', params.account.toString()]);
    }

    const { documentId, origin, urlParams, tabId } =
      await createConnectingAppSearchParamsWithLastKnownAccount(port, requestParams);

    /* HACK -- Cat21: the request is kept before its window opens. Upstream:
    const { id } = await triggerRequestPopupWindowOpen(RouteUrls.RpcSendTransfer, urlParams);

    sendErrorResponseOnUserPopupClose({ documentId, tabId, id, request }); */
    await openRequestToApprove({
      path: RouteUrls.RpcSendTransfer,
      urlParams,
      documentId,
      origin,
      tabId,
      request,
    });
  }
);
