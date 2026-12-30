import { logger } from '@shared/logger';
import { InternalMethods } from '@shared/message-types';
import { BackgroundMessages } from '@shared/messages';

import { syncAddressMonitor } from '@background/monitors/address-monitor';

// HACK -- Cat21: see the five methods below.
import { connectSite, disconnectSite } from './connect-site';
import { endWalletUse, removeDamagedWallet, removeWallet } from './end-wallet';

function validateMessagesAreFromExtension(sender: chrome.runtime.MessageSender) {
  // Only respond to internal messages from our UI, not content scripts in other applications
  return sender.url?.startsWith(chrome.runtime.getURL(''));
}

function makeFormStateKey(tabId: number) {
  return 'form-state-' + tabId.toString();
}

async function removeFormState(tabId: number) {
  return chrome.storage.session.remove(makeFormStateKey(tabId));
}

// Remove any persisted form state when a tab is closed
chrome.tabs.onRemoved.addListener(tabId => removeFormState(tabId));

function logInternalMessage(message: { method: string }) {
  if (['persist/REHYDRATE', 'persist/PERSIST'].includes(message.method)) return;
  // HACK -- Cat21 (audit H3): log the method name only; the full message
  // can carry payloads (seed, PSBT, signing material) that should NOT
  // land in the persisted log ring buffer.
  logger.debug('Internal message', { method: message.method });
}

export async function internalBackgroundMessageHandler(
  message: BackgroundMessages,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: any) => void
) {
  if (!validateMessagesAreFromExtension(sender)) {
    /* HACK -- Cat21: a fixed message, see `log-entry.ts`. Upstream:
    logger.error('Error: Received background script msg from ' + sender.url);
    */
    logger.error('Error: Received background script msg from outside', { url: sender.url });
    sendResponse();
    return;
  }

  logInternalMessage(message);

  switch (message.method) {
    case InternalMethods.AddressMonitorUpdated:
      /* HACK -- Cat21: a window that shows a wallet that is gone changes nothing. Upstream:
      await syncAddressMonitor(message.payload.addresses);
      */
      await syncAddressMonitor(message.payload.addresses, message.payload.walletId).catch(
        (error: unknown) =>
          logger.error('The addresses of a window were not taken', { error: String(error) })
      );
      break;
    // HACK -- Cat21: the answer says whether the wallet is gone.
    case InternalMethods.RemoveWallet:
      sendResponse(await removeWallet(message.payload.walletId));
      return;
    case InternalMethods.RemoveDamagedWallet:
      sendResponse(await removeDamagedWallet());
      return;
    case InternalMethods.EndWalletUse:
      sendResponse(await endWalletUse(message.payload.walletId));
      return;
    // HACK -- Cat21: the answer says whether it is stored.
    case InternalMethods.ConnectSite:
      sendResponse(await connectSite(message.payload.walletId, message.payload.site));
      return;
    case InternalMethods.DisconnectSite:
      sendResponse(await disconnectSite(message.payload.walletId, message.payload.origin));
      return;
    default:
      break;
  }

  /* HACK -- Cat21: the removal itself ends it (`end-wallet.ts`). Upstream:
  if (message.method.includes('bitcoinKeys/signOut')) {
    await syncAddressMonitor([]);
  }
  */

  sendResponse();
}
