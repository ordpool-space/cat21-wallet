import { RpcErrorCode, type RpcRequests, createRpcErrorResponse } from '@leather.io/rpc';

import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';

import { connectionOf } from './connected-sites';
import { getOriginFromPort, getOriginatingFrameFromPort } from './rpc-request-utils';

/** What every page may ask. */
const methodsForAll: string[] = ['getInfo', 'supportedMethods'];

/** Why a page gets no window for its request, or null when it does. */
async function refusalOf(method: string, origin = '') {
  if (methodsForAll.includes(method)) return null;
  // A page in a sandbox has the origin "null", like every other one there.
  if (!/^https?:\/\//u.test(origin)) return 'This page cannot be connected.';
  if (method === 'getAddresses' || (await connectionOf(origin))) return null;
  return 'This site is not connected. Call getAddresses first.';
}

/** Runs the handler of a request only for a connected site, and `getAddresses` to connect one. */
export async function answerUnconnected(
  request: RpcRequests,
  port: chrome.runtime.Port,
  handle: () => Promise<void> | void
): Promise<void> {
  const message = await refusalOf(request.method, getOriginFromPort(port));
  if (message === null) return handle();
  void sendMessageToOriginatingFrame(
    getOriginatingFrameFromPort(port),
    createRpcErrorResponse(request.method, {
      id: request.id,
      error: { code: RpcErrorCode.UNAUTHENTICATED, message },
    })
  );
}
