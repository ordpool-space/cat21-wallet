import * as btc from '@scure/btc-signer';
import { hexToBytes } from '@stacks/common';

import { isWshDescriptor } from '@leather.io/bitcoin';
import { RpcErrorCode, createRpcErrorResponse, signPsbt } from '@leather.io/rpc';
import { ensureArray, isDefined, isUndefined } from '@leather.io/utils';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { RouteUrls } from '@shared/route-urls';
import {
  formatValidationErrors,
  getRpcParamErrors,
  validateRpcParams,
} from '@shared/rpc/methods/validation.utils';
import { namesUnknownNetwork, unknownNetworkMessage } from '@shared/rpc/rpc-schemas';

import { trackRpcRequestError, trackRpcRequestSuccess } from '../rpc-helpers';
import { defineRpcRequestHandler } from '../rpc-message-handler';
import {
  RequestParams,
  createConnectingAppSearchParamsWithLastKnownAccount,
  getOriginatingFrameFromPort,
  openRequestToApprove,
} from '../rpc-request-utils';

function validatePsbt(hex: string) {
  try {
    btc.Transaction.fromPSBT(hexToBytes(hex));
    return true;
  } catch {
    return false;
  }
}

function validateRpcSignPsbtParams(obj: unknown) {
  return validateRpcParams(obj, signPsbt.params);
}

function getRpcSignPsbtParamErrors(obj: unknown) {
  return formatValidationErrors(getRpcParamErrors(obj, signPsbt.params));
}
export const signPsbtHandler = defineRpcRequestHandler(signPsbt.method, async (request, port) => {
  if (isUndefined(request.params)) {
    void trackRpcRequestError({ endpoint: request.method, error: 'Undefined parameters' });
    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse(request.method, {
        id: request.id,
        error: { code: RpcErrorCode.INVALID_REQUEST, message: 'Parameters undefined' },
      })
    );
    return;
  }

  if (!validateRpcSignPsbtParams(request.params)) {
    void trackRpcRequestError({ endpoint: request.method, error: 'Invalid parameters' });
    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse(request.method, {
        id: request.id,
        error: {
          code: RpcErrorCode.INVALID_PARAMS,
          message: getRpcSignPsbtParamErrors(request.params),
        },
      })
    );
    return;
  }

  /* HACK -- Cat21: an unknown network name is refused, as `sendTransfer` and `signMessage` do. */
  if (namesUnknownNetwork(request.params.network)) {
    void trackRpcRequestError({ endpoint: request.method, error: 'Invalid parameters' });
    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse(request.method, {
        id: request.id,
        error: { code: RpcErrorCode.INVALID_PARAMS, message: unknownNetworkMessage },
      })
    );
    return;
  }

  if (!validatePsbt(request.params.hex)) {
    void trackRpcRequestError({ endpoint: request.method, error: 'Invalid PSBT' });

    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse('signPsbt', {
        id: request.id,
        error: { code: RpcErrorCode.INVALID_PARAMS, message: 'Invalid PSBT hex' },
      })
    );
    return;
  }

  if (isDefined(request.params.descriptor) && !isWshDescriptor(request.params.descriptor)) {
    void trackRpcRequestError({ endpoint: request.method, error: 'Invalid descriptor' });

    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse('signPsbt', {
        id: request.id,
        error: {
          code: RpcErrorCode.INVALID_PARAMS,
          message: 'Only wsh() descriptors are supported',
        },
      })
    );
    return;
  }

  const requestParams: RequestParams = [
    ['hex', request.params.hex],
    ['requestId', request.id],
  ];

  if (isDefined(request.params.account)) {
    requestParams.push(['accountIndex', request.params.account.toString()]);
  }

  if (isDefined(request.params.broadcast)) {
    requestParams.push(['broadcast', request.params.broadcast.toString()]);
  }

  if (isDefined(request.params.network)) {
    requestParams.push(['network', request.params.network.toString()]);
  }

  if (isDefined(request.params.descriptor)) {
    requestParams.push(['descriptor', request.params.descriptor]);
  }

  if (isDefined(request.params.signAtIndex))
    ensureArray(request.params.signAtIndex).forEach(index =>
      requestParams.push(['signAtIndex', index.toString()])
    );

  // HACK -- Cat21: the sighash types the request allows reach the signer (port of
  // upstream 9b4d0f46d); upstream a6460b4d passes none.
  if (isDefined(request.params.allowedSighash))
    request.params.allowedSighash.forEach(sighash =>
      requestParams.push(['allowedSighash', sighash.toString()])
    );

  void trackRpcRequestSuccess({ endpoint: request.method });

  const { documentId, origin, urlParams, tabId } =
    await createConnectingAppSearchParamsWithLastKnownAccount(port, requestParams);

  /* HACK -- Cat21: the request is kept before its window opens. Upstream:
  const { id } = await triggerRequestPopupWindowOpen(RouteUrls.RpcSignPsbt, urlParams);

  sendErrorResponseOnUserPopupClose({
    documentId,
    tabId,
    id,
    request,
    message: 'User rejected signing PSBT request',
  }); */
  await openRequestToApprove({
    path: RouteUrls.RpcSignPsbt,
    urlParams,
    documentId,
    origin,
    tabId,
    request,
    message: 'User rejected signing PSBT request',
  });
});
