import type { AccountId } from '@leather.io/models';

import { InternalMethods } from '@shared/message-types';
import type { BackgroundMessages } from '@shared/messages';

import { useOnMount } from '@app/common/hooks/use-on-mount';

export function useOnChangeAccount(handler: (accountId: AccountId) => void) {
  useOnMount(() => {
    /* HACK -- Cat21: only the service worker answers a message. Upstream:
    chrome.runtime.onMessage.addListener((message: BackgroundMessages, _sender, sendResponse) => {
      if (message?.method === InternalMethods.AccountChanged) handler(message.payload);
      sendResponse();
    });
    */
    chrome.runtime.onMessage.addListener((message: BackgroundMessages) => {
      if (message?.method === InternalMethods.AccountChanged) handler(message.payload);
    });
  });
}
