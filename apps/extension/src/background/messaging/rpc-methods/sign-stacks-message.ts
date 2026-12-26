import { serializeCV } from '@stacks/transactions';

import {
  RpcErrorCode,
  type RpcRequest,
  type StxSignMessageRequestParamsStructured,
  createRpcErrorResponse,
  stxSignMessage,
  stxSignStructuredMessage,
} from '@leather.io/rpc';
import { isDefined, isString, isUndefined } from '@leather.io/utils';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { RouteUrls } from '@shared/route-urls';
import {
  getRpcSignStacksMessageParamErrors,
  validateRpcSignStacksMessageParams,
} from '@shared/rpc/methods/sign-stacks-message';

import { trackRpcRequestError, trackRpcRequestSuccess } from '../rpc-helpers';
import { defineRpcRequestHandler } from '../rpc-message-handler';
import {
  RequestParams,
  createConnectingAppSearchParamsWithLastKnownAccount,
  getOriginatingFrameFromPort,
  sendErrorResponseOnUserPopupClose,
  triggerRequestPopupWindowOpen,
} from '../rpc-request-utils';

async function handleRpcSignStacksMessage(
  method: 'stx_signMessage' | 'stx_signStructuredMessage',
  request: RpcRequest<typeof stxSignMessage> | RpcRequest<typeof stxSignStructuredMessage>,
  port: chrome.runtime.Port,
  requestParams: RequestParams
) {
  if (isUndefined(request.params)) {
    void trackRpcRequestError({ endpoint: method, error: 'Undefined parameters' });
    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse(method, {
        id: request.id,
        error: { code: RpcErrorCode.INVALID_REQUEST, message: 'Parameters undefined' },
      })
    );
    return;
  }

  if (!validateRpcSignStacksMessageParams(request.params)) {
    void trackRpcRequestError({ endpoint: method, error: 'Invalid parameters' });
    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse(method, {
        id: request.id,
        error: {
          code: RpcErrorCode.INVALID_PARAMS,
          message: getRpcSignStacksMessageParamErrors(request.params),
        },
      })
    );
    return;
  }

  void trackRpcRequestSuccess({ endpoint: method });

  const { documentId, urlParams, tabId } =
    await createConnectingAppSearchParamsWithLastKnownAccount(port, requestParams);

  const { id } = await triggerRequestPopupWindowOpen(RouteUrls.RpcStacksSignature, urlParams);
  sendErrorResponseOnUserPopupClose({ documentId, tabId, id, request });
}
// HACK -- Cat21: removed `export` (upstream Stacks/Ledger/Network/Swap surface unrouted by ADR-1 BTC-L1-only scope). HARD RULE #5 — restore on consumer wire-up.
// @ts-expect-error TS6133 -- HACK keeps declaration alive; remove with the `export` restore.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- HACK companion to the @ts-expect-error above.
const stxSignMessageHandler = defineRpcRequestHandler(
  stxSignMessage.method,
  async (request, port) => {
    const requestParams: RequestParams = [
      ['message', request.params.message],
      ['messageType', request.params.messageType ?? 'utf8'],
      ['requestId', request.id],
    ];

    if (isDefined(request.params.network)) {
      requestParams.push(['network', request.params.network.toString()]);
    }

    if ('domain' in request.params) {
      requestParams.push([
        'domain',
        (request.params as StxSignMessageRequestParamsStructured).domain.toString(),
      ]);
    }

    return handleRpcSignStacksMessage(request.method, request, port, requestParams);
  }
);

// HACK -- Cat21: removed `export` (upstream Stacks/Ledger/Network/Swap surface unrouted by ADR-1 BTC-L1-only scope). HARD RULE #5 — restore on consumer wire-up.
// @ts-expect-error TS6133 -- HACK keeps declaration alive; remove with the `export` restore.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- HACK companion to the @ts-expect-error above.
const stxSignStructuredMessageHandler = defineRpcRequestHandler(
  stxSignStructuredMessage.method,
  async (request, port) => {
    const requestParams: RequestParams = [
      ['requestId', request.id],
      ['messageType', 'structured'],
      [
        'message',
        isString(request.params.message)
          ? request.params.message
          : serializeCV(request.params.message),
      ],
      [
        'domain',
        isString(request.params.domain)
          ? request.params.domain
          : serializeCV(request.params.domain),
      ],
    ];

    return handleRpcSignStacksMessage(request.method, request, port, requestParams);
  }
);
