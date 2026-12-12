import { createRpcSuccessResponse, supportedMethods } from '@leather.io/rpc';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';

import { defineRpcRequestHandler } from '../rpc-message-handler';
import { createConnectingAppSearchParamsWithLastKnownAccount } from '../rpc-request-utils';

export const supportedMethodsHandler = defineRpcRequestHandler(
  supportedMethods.method,
  async (request, port) => {
    const { documentId, tabId } = await createConnectingAppSearchParamsWithLastKnownAccount(port);
    void sendMessageToOriginatingFrame(
      { documentId, tabId },
      createRpcSuccessResponse(supportedMethods.method, {
        id: request.id,
        result: {
          documentation: 'https://leather.gitbook.io/developers/home/welcome',
          methods: [
            {
              name: 'open',
              docsUrl: ['https://leather.gitbook.io/developers/bitcoin/connect-users/open'],
            },
            {
              name: 'getAddresses',
              docsUrl: [
                'https://leather.gitbook.io/developers/bitcoin/connect-users/get-addresses',
                'https://btckit.org/docs/requests/getaddresses',
              ],
            },
            {
              name: 'signMessage',
              docsUrl: 'https://leather.gitbook.io/developers/bitcoin/sign-messages',
            },
            {
              name: 'sendTransfer',
              docsUrl:
                'https://leather.gitbook.io/developers/bitcoin/sign-transactions/sending-bitcoin',
            },
            {
              name: 'signPsbt',
              docsUrl:
                'https://leather.gitbook.io/developers/bitcoin/sign-transactions/partially-signed-bitcoin-transactions-psbts',
            },
          ],
        },
      })
    );
  }
);
