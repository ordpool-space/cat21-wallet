import { createRpcSuccessResponse, open } from '@leather.io/rpc';

import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { RouteUrls } from '@shared/route-urls';

import { openNewTabWithWallet, trackRpcRequestSuccess } from '../rpc-helpers';
import { defineRpcRequestHandler } from '../rpc-message-handler';
import {
  createConnectingAppSearchParamsWithLastKnownAccount,
  openRequestWindow,
} from '../rpc-request-utils';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, and asks here for the permission of
 * the site; `answerUnconnected` does it for every method. */
export const openHandler = defineRpcRequestHandler(open.method, async (request, port) => {
  const { documentId, urlParams, tabId } =
    await createConnectingAppSearchParamsWithLastKnownAccount(port, [['requestId', request.id]]);

  switch (request.params.mode) {
    case 'fullpage':
      void openNewTabWithWallet();
      break;
    case 'popup':
    default: {
      /* HACK -- Cat21: the site is told when the browser opens no window. Upstream:
      void triggerRequestPopupWindowOpen(RouteUrls.Home, urlParams); */
      const path = RouteUrls.Home;
      const id = await openRequestWindow({ path, urlParams, documentId, tabId, request });
      if (id === null) return;
      break;
    }
  }

  void trackRpcRequestSuccess({ endpoint: request.method });

  void sendMessageToOriginatingFrame(
    { documentId, tabId },
    createRpcSuccessResponse('open', {
      id: request.id,
      result: { success: true },
    })
  );
});
