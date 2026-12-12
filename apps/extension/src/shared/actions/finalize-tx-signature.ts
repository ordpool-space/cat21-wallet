import { logger } from '@shared/logger';
import { TxResult } from '@shared/message-types';
/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { closeWindow } from '@shared/utils';
import { analytics } from '@shared/utils/analytics';

import { formatTxSignatureResponse } from './finalize-tx-signature-format';

interface FinalizeTxSignatureArgs {
  requestPayload: string;
  data: TxResult | 'cancel';
  documentId: string;
  tabId: number;
}

export function finalizeTxSignature({
  requestPayload,
  data,
  documentId,
  tabId,
}: FinalizeTxSignatureArgs) {
  try {
    const responseMessage = formatTxSignatureResponse({ payload: requestPayload, response: data });
    void sendMessageToOriginatingFrame({ documentId, tabId }, responseMessage);
    closeWindow();
  } catch (e) {
    // EXPERIMENT:
    // My own testing shows that `sendMessage` doesn't throw yet users have
    // reported these errors. Tracking here to see if we are able to detect this
    // happening.
    analytics?.track('finalize_tx_signature_error_thrown', { data: e });
    logger.error('Error in finalising tx signature', e);
  }
}
