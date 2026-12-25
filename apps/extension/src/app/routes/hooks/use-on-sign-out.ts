import { resetWallet } from '@leather.io/state';

import { useOnMount } from '@app/common/hooks/use-on-mount';

export function useOnSignOut(handler: () => void) {
  useOnMount(() => {
    /* HACK -- Cat21: only the service worker answers a message. Upstream:
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.method === resetWallet.type) handler();
      sendResponse();
    });
    */
    chrome.runtime.onMessage.addListener(message => {
      if (message?.method === resetWallet.type) handler();
    });
  });
}
