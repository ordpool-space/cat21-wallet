import { InternalMethods } from '@shared/message-types';

import { endWalletUse, removeWallet } from '@background/messaging/internal-methods/end-wallet';

type Method = InternalMethods.RemoveWallet | InternalMethods.EndWalletUse;

function asks(
  message: unknown,
  method: Method
): message is { payload: { walletId: string | null } } {
  return (
    typeof message === 'object' &&
    message !== null &&
    'method' in message &&
    message.method === method
  );
}

/**
 * `chrome.runtime.sendMessage` of a page, answered by the service worker's real removal, and by
 * what it ends before another wallet takes the place of the stored one.
 */
export function sendToRemovingWorker(message: unknown): Promise<unknown> {
  if (asks(message, InternalMethods.RemoveWallet)) return removeWallet(message.payload.walletId);
  if (asks(message, InternalMethods.EndWalletUse)) return endWalletUse(message.payload.walletId);
  return Promise.resolve();
}
