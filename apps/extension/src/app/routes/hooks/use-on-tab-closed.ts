import { useEffect } from 'react';

import { InternalMethods } from '@shared/message-types';
import { BackgroundMessages } from '@shared/messages';
import { analytics } from '@shared/utils/analytics';

import { useDefaultRequestParams } from '@app/common/hooks/use-default-request-search-params';

export function useOnOriginTabClose(handler: () => void) {
  const { tabId } = useDefaultRequestParams();

  useEffect(() => {
    /* HACK -- Cat21: only the service worker answers a message. Upstream:
    function messageHandler(
      message: BackgroundMessages,
      _sender: chrome.runtime.MessageSender,
      sendResponse: () => void
    ) {
    */
    function messageHandler(message: BackgroundMessages) {
      if (message.method !== InternalMethods.OriginatingTabClosed) return;

      if (message.payload.tabId === tabId) {
        handler();
        analytics.track('requesting_origin_tab_closed_with_pending_action');
      }
      /* HACK -- Cat21: see above. Upstream:
      sendResponse();
      */
    }

    chrome.runtime.onMessage.addListener(messageHandler);

    // HACK -- Cat21: another page of this window does not close it. Upstream:
    // return () => chrome.runtime.onMessage.removeListener(handler);
    return () => chrome.runtime.onMessage.removeListener(messageHandler);

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
