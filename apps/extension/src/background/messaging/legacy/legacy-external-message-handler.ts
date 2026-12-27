import { RpcErrorCode } from '@leather.io/rpc';

import { LegacyMessageFromContentScript } from '@shared/message-types';
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';

import { getOriginatingFrameFromPort } from '@background/messaging/rpc-request-utils';

export function isLegacyMessage(message: any): message is LegacyMessageFromContentScript {
  // Now that we use a RPC communication style, we can infer
  // legacy message types by presence of an id
  const hasIdProp = 'id' in message;
  return !hasIdProp;
}

/* HACK -- Cat21: no message of the old format opens a window. An answer finds its request by the
 * id, so a message without one is refused, with the `null` id JSON-RPC 2.0 names for it, and only
 * to the requesting document (documentId). Upstream opens a window for each of the five. */
export function handleLegacyExternalMethodFormat(port: chrome.runtime.Port) {
  return sendMessageToOriginatingFrame(getOriginatingFrameFromPort(port), {
    jsonrpc: '2.0',
    id: null,
    error: { code: RpcErrorCode.INVALID_REQUEST, message: 'A request needs an id.' },
  });
}
