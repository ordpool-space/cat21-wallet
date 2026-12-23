import {
  RpcErrorCode,
  type RpcRequest,
  createRpcErrorResponse,
  encodeBase64Json,
  getAddresses,
  stxGetAddresses,
} from '@leather.io/rpc';

import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { RouteUrls } from '@shared/route-urls';
import { namesUnknownNetwork, unknownNetworkMessage } from '@shared/rpc/rpc-schemas';

import { trackRpcRequestError, trackRpcRequestSuccess } from '../rpc-helpers';
import { defineRpcRequestHandler } from '../rpc-message-handler';
import {
  createConnectingAppMetadataSearchParams,
  getOriginatingFrameFromPort,
  openRequestWindow,
  sendErrorResponseOnUserPopupClose,
} from '../rpc-request-utils';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. */
async function sharedGetAddressesHandler(
  request: RpcRequest<typeof getAddresses> | RpcRequest<typeof stxGetAddresses>,
  port: chrome.runtime.Port
) {
  /* HACK -- Cat21: an unknown network name is refused, as `sendTransfer` and `signMessage` do.
     `null` and an empty name are no name, so the addresses are those of the set network. */
  const network = request.params?.network || undefined;
  if (namesUnknownNetwork(network)) {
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

  const { documentId, origin, urlParams, tabId } = createConnectingAppMetadataSearchParams(port, [
    ['requestId', request.id],
    ['rpcRequest', encodeBase64Json(request)],
  ]);

  if (network) {
    urlParams.append('network', network);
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

// HACK -- Cat21: removed `export` (upstream Stacks/Ledger/Network/Swap surface unrouted by ADR-1 BTC-L1-only scope). HARD RULE #5 — restore on consumer wire-up.
// @ts-expect-error TS6133 -- HACK keeps declaration alive; remove with the `export` restore.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- HACK companion to the @ts-expect-error above.
const stxGetAddressesHandler = defineRpcRequestHandler(
  stxGetAddresses.method,
  sharedGetAddressesHandler
);
