import { createRpcSuccessResponse, supportedMethods } from '@leather.io/rpc';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';

import { defineRpcRequestHandler } from '../rpc-message-handler';
import { createConnectingAppSearchParamsWithLastKnownAccount } from '../rpc-request-utils';

/* HACK -- Cat21: what this wallet answers to a site is described in its repository. */
const integrationDocUrl =
  'https://github.com/ordpool-space/cat21-wallet/blob/main/INTEGRATION-ORDPOOL-SDK.md';

export const supportedMethodsHandler = defineRpcRequestHandler(
  supportedMethods.method,
  async (request, port) => {
    const { documentId, tabId } = await createConnectingAppSearchParamsWithLastKnownAccount(port);
    void sendMessageToOriginatingFrame(
      { documentId, tabId },
      createRpcSuccessResponse(supportedMethods.method, {
        id: request.id,
        result: {
          documentation: integrationDocUrl,
          methods: [
            {
              name: 'open',
              docsUrl: [integrationDocUrl],
            },
            {
              name: 'getAddresses',
              docsUrl: [integrationDocUrl, 'https://btckit.org/docs/requests/getaddresses'],
            },
            {
              name: 'signMessage',
              docsUrl: integrationDocUrl,
            },
            {
              name: 'sendTransfer',
              docsUrl: integrationDocUrl,
            },
            {
              name: 'signPsbt',
              docsUrl: integrationDocUrl,
            },
          ],
        },
      })
    );
  }
);
