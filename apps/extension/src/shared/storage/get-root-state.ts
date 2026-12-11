import { RpcErrorCode, type RpcMethodNames, createRpcErrorResponse } from '@leather.io/rpc';

/* HACK -- Cat21: answers only the requesting frame (upstream 2fd3af365, frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';

import type { RootState } from '@app/store';

export async function getRootState() {
  const storage = await chrome.storage.local.get(['persist:root']);
  if (!storage || !storage['persist:root']) return null;
  return storage['persist:root'] as RootState;
}

interface SendMissingStateErrorToTabArgs {
  frameId: number;
  tabId: number;
  method: RpcMethodNames;
  id: string;
}
export function sendMissingStateErrorToTab({
  frameId,
  tabId,
  method,
  id,
}: SendMissingStateErrorToTabArgs) {
  return sendMessageToOriginatingFrame(
    { frameId, tabId },
    createRpcErrorResponse(method, {
      id,
      error: {
        code: RpcErrorCode.INTERNAL_ERROR,
        message: 'Internal error, wallet not initialized',
      },
    })
  );
}
