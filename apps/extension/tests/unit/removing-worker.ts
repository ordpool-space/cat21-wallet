import { InternalMethods } from '@shared/message-types';

import { removeWallet } from '@background/messaging/internal-methods/end-wallet';

function isRemoval(message: unknown): message is { payload: { walletId: string | null } } {
  return (
    typeof message === 'object' &&
    message !== null &&
    'method' in message &&
    message.method === InternalMethods.RemoveWallet
  );
}

/** `chrome.runtime.sendMessage` of a page, answered by the service worker's real removal. */
export function sendToRemovingWorker(message: unknown): Promise<unknown> {
  return isRemoval(message) ? removeWallet(message.payload.walletId) : Promise.resolve();
}
