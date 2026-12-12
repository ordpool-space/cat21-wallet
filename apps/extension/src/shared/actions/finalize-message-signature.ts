import { SignatureData } from '@stacks/connect-jwt';

/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { closeWindow } from '@shared/utils';

import { formatMessageSigningResponse } from './finalize-message-signature-format';

interface FinalizeMessageSignatureArgs {
  requestPayload: string;
  documentId: string;
  tabId: number;
  data: SignatureData | string;
}
export function finalizeMessageSignature({
  requestPayload,
  data,
  documentId,
  tabId,
}: FinalizeMessageSignatureArgs) {
  const responseMessage = formatMessageSigningResponse({ request: requestPayload, response: data });
  void sendMessageToOriginatingFrame({ documentId, tabId }, responseMessage);
  closeWindow();
}
