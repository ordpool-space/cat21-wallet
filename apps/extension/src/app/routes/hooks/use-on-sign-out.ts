import { resetWallet } from '@leather.io/state';

import { useOnMount } from '@app/common/hooks/use-on-mount';

import { walletNamedIn } from './named-wallet';

/* HACK -- Cat21: the handler is told which wallet. Upstream:
export function useOnSignOut(handler: () => void) {
*/
export function useOnSignOut(handler: (walletId: string | null) => void) {
  useOnMount(() => {
    /* HACK -- Cat21: only the service worker answers a message. Upstream:
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.method === resetWallet.type) handler();
      sendResponse();
    });
    */
    chrome.runtime.onMessage.addListener(message => {
      if (message?.method === resetWallet.type) handler(walletNamedIn(message));
    });
  });
}
