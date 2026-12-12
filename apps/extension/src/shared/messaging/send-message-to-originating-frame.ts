import { logger } from '@shared/logger';

// The document that sent the request. A documentId names exactly that document: after its frame
// navigates, an answer addressed to it reaches nothing instead of the new page. Only documentId is
// passed to `chrome.tabs.sendMessage`; the typings do not say what Chrome does with both options.
export interface OriginatingFrame {
  documentId: string;
  tabId: number;
}

// An empty documentId (a popup url without the param) addresses no document, so nothing is sent.
export function sendMessageToOriginatingFrame(
  { documentId, tabId }: OriginatingFrame,
  message: unknown
): Promise<unknown> {
  if (documentId === '') {
    logger.error('Answer dropped: the request names no originating document');
    return Promise.resolve(undefined);
  }
  return chrome.tabs.sendMessage(tabId, message, { documentId });
}
