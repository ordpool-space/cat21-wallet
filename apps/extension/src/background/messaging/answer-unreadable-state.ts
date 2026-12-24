import { RpcErrorCode, type RpcRequests, createRpcErrorResponse } from '@leather.io/rpc';

import { logger } from '@shared/logger';
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { RootStateUnreadableError } from '@shared/storage/get-root-state';

import { getOriginatingFrameFromPort } from './rpc-request-utils';

/** Runs the handler of a site's request. A stored state it cannot read is told to the site. */
export async function answerUnreadableState(
  request: RpcRequests,
  port: chrome.runtime.Port,
  handle: () => Promise<void> | void
): Promise<void> {
  try {
    await handle();
  } catch (err) {
    if (!(err instanceof RootStateUnreadableError)) throw err;
    logger.error('A request was refused: the stored state is unreadable');
    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse(request.method, {
        id: request.id,
        error: { code: RpcErrorCode.INTERNAL_ERROR, message: err.message },
      })
    );
  }
}
