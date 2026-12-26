import { RpcErrorCode, type RpcMethodNames, createRpcErrorResponse } from '@leather.io/rpc';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';

import type { RootState } from '@app/store';

/** HACK -- Cat21: the stored state is there and cannot be read, which is not "no wallet". */
export class RootStateUnreadableError extends Error {
  constructor(options?: { cause: unknown }) {
    super('The wallet could not read its own state. Try again.', options);
    this.name = 'RootStateUnreadableError';
  }
}

function hasPermissions(root: unknown): root is RootState {
  const permissions = Object(Object(root).appPermissions);
  return typeof permissions.entities === 'object' && permissions.entities !== null;
}

export async function getRootState() {
  /* HACK -- Cat21: see `RootStateUnreadableError`. Upstream:
  const storage = await chrome.storage.local.get(['persist:root']);
  if (!storage || !storage['persist:root']) return null;
  return storage['persist:root'] as RootState;
  */
  const storage = await chrome.storage.local.get(['persist:root']).catch((cause: unknown) => {
    throw new RootStateUnreadableError({ cause });
  });
  const root: unknown = storage['persist:root'];
  if (root === undefined || root === null) return null;
  if (!hasPermissions(root)) throw new RootStateUnreadableError();
  return root;
}

interface SendMissingStateErrorToTabArgs {
  documentId: string;
  tabId: number;
  method: RpcMethodNames;
  id: string;
}
export function sendMissingStateErrorToTab({
  documentId,
  tabId,
  method,
  id,
}: SendMissingStateErrorToTabArgs) {
  return sendMessageToOriginatingFrame(
    { documentId, tabId },
    createRpcErrorResponse(method, {
      id,
      error: {
        code: RpcErrorCode.INTERNAL_ERROR,
        message: 'Internal error, wallet not initialized',
      },
    })
  );
}
