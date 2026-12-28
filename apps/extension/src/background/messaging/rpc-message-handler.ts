import {
  RpcEndpointMap,
  RpcErrorCode,
  type RpcRequests,
  createRpcErrorResponse,
} from '@leather.io/rpc';

import { logger } from '@shared/logger';
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';

// HACK -- Cat21: see `rpcMessageHandler`.
import { answerUnconnected } from './answer-unconnected';
import { answerUnreadableState } from './answer-unreadable-state';
import { getAddressesHandler } from './rpc-methods/get-addresses';
/* HACK -- Cat21: stxGetAddressesHandler import dropped per ADR-1 + ADR-7 hide non-BTC-L1.
 * Original: `import { getAddressesHandler, stxGetAddressesHandler } from './rpc-methods/get-addresses';` */
import { getInfoHandler } from './rpc-methods/get-info';
import { openHandler } from './rpc-methods/open';
import { sendTransferHandler } from './rpc-methods/send-transfer';
import { signMessageHandler } from './rpc-methods/sign-message';
import { signPsbtHandler } from './rpc-methods/sign-psbt';
import { supportedMethodsHandler } from './rpc-methods/supported-methods';
/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Original:
 * `import { getTabIdFromPort, listenForOriginTabClose } from './rpc-request-utils';`
 * `void chrome.tabs.sendMessage(getTabIdFromPort(port), ...)` for METHOD_NOT_FOUND. */
import { getOriginatingFrameFromPort, listenForOriginTabClose } from './rpc-request-utils';

type RpcHandler<T> = (request: T, port: chrome.runtime.Port) => Promise<void> | void;

type RpcHandlers = {
  [Method in keyof RpcEndpointMap]: RpcHandler<RpcEndpointMap[Method]['request']>;
};

const rpcHandlers: Partial<RpcHandlers> = {};

function registerRpcRequestHandler<M extends RpcRequests['method']>(
  method: M,
  handler: RpcHandler<RpcEndpointMap[M]['request']>
) {
  rpcHandlers[method] = handler;
}

export function defineRpcRequestHandler<M extends RpcRequests['method']>(
  method: M,
  handler: RpcHandler<RpcEndpointMap[M]['request']>
) {
  return [method, handler] as const;
}

export async function rpcMessageHandler(request: RpcRequests, port: chrome.runtime.Port) {
  /* HACK -- Cat21: an answer finds its request by the id, so a message without one is refused,
   * with the `null` id JSON-RPC 2.0 names for it, and only to the requesting document. */
  if (!('id' in request)) {
    await sendMessageToOriginatingFrame(getOriginatingFrameFromPort(port), {
      jsonrpc: '2.0',
      id: null,
      error: { code: RpcErrorCode.INVALID_REQUEST, message: 'A request needs an id.' },
    });
    return;
  }

  listenForOriginTabClose({ tabId: port.sender?.tab?.id });

  // HACK -- Cat21: log only the method name, not the full request payload.
  // Audit H3: the original `logger.info(..., request)` shipped PSBT bytes,
  // recipient addresses, and sign-message payloads into the
  // chrome.storage.local logger ring buffer (2000 entries) and out via
  // `copyLogsToClipboard()`. Method name alone is enough for debugging
  // dispatcher routing; payload-level inspection happens in the handler.
  logger.info(`Received RPC request ${request.method}`);

  // This typecast safely bypasses the compiler since it cannot infer or narrow
  // the type to know the `request` being passed to `handler` is the correct
  // one. Type safety is guaranteed by `registerRpcRequestHandler`
  const handler = rpcHandlers[request.method] as RpcHandler<any>;

  /* HACK -- Cat21: a site is answered also when the stored state cannot be read, and one
   * that is not connected hears so before a window opens. Upstream:
  if (handler) return await handler(request, port);
  */
  if (handler) {
    return await answerUnreadableState(request, port, () =>
      answerUnconnected(request, port, () => handler(request, port))
    );
  }

  void sendMessageToOriginatingFrame(
    getOriginatingFrameFromPort(port),
    createRpcErrorResponse(request.method, {
      id: request.id,
      error: {
        code: RpcErrorCode.METHOD_NOT_FOUND,
        message: `"${request.method}" is not supported. Try running \`.request('supportedMethods')\` to see what CAT-21 wallet can do.`,
      },
    })
  );
}

registerRpcRequestHandler(...getAddressesHandler);
registerRpcRequestHandler(...getInfoHandler);
registerRpcRequestHandler(...openHandler);
registerRpcRequestHandler(...sendTransferHandler);
registerRpcRequestHandler(...signMessageHandler);
registerRpcRequestHandler(...signPsbtHandler);
registerRpcRequestHandler(...supportedMethodsHandler);
