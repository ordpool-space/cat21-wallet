import { type RpcRequest, encodeBase64Json, getAddresses } from '@leather.io/rpc';

import { RouteUrls } from '@shared/route-urls';

import { trackRpcRequestSuccess } from '../rpc-helpers';
import { defineRpcRequestHandler } from '../rpc-message-handler';
import {
  createConnectingAppMetadataSearchParams,
  openRequestWindow,
  sendErrorResponseOnUserPopupClose,
} from '../rpc-request-utils';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. No request asks
 * for Stacks addresses. */
async function sharedGetAddressesHandler(
  request: RpcRequest<typeof getAddresses>,
  port: chrome.runtime.Port
) {
  const { documentId, origin, urlParams, tabId } = createConnectingAppMetadataSearchParams(port, [
    ['requestId', request.id],
    ['rpcRequest', encodeBase64Json(request)],
  ]);

  if (request.params && request.params.network) {
    urlParams.append('network', request.params.network);
  }

  /* HACK -- Cat21: the site is told when the browser opens no window. Upstream:
  const { id } = await triggerRequestPopupWindowOpen(RouteUrls.RpcGetAddresses, urlParams); */
  const id = await openRequestWindow({
    path: RouteUrls.RpcGetAddresses,
    urlParams,
    documentId,
    tabId,
    request,
  });
  if (id === null) return;
  void trackRpcRequestSuccess({ endpoint: request.method });

  sendErrorResponseOnUserPopupClose({ documentId, origin, tabId, id, request });
}

export const getAddressesHandler = defineRpcRequestHandler(
  getAddresses.method,
  sharedGetAddressesHandler
);
