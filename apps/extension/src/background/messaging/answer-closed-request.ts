import { z } from 'zod';

import { delay } from '@leather.io/utils';

import { logger } from '@shared/logger';
import {
  type AnswerOnClose,
  forgetAnswerOnClose,
  readAnswerOnClose,
} from '@shared/messaging/answer-on-window-close';
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';

/** A node lists a transaction shortly after it took it, so one miss says nothing. */
const lookUps = 6;
const lookUpPauseMs = 2_000;
const lookUpTimeoutMs = 3_000;

const transactionSchema = z.object({ txid: z.string() }).passthrough();

async function isKnownToNetwork(bitcoinUrl: string, txid: string): Promise<boolean> {
  try {
    const response = await fetch(`${bitcoinUrl.replace(/\/+$/u, '')}/tx/${txid}`, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(lookUpTimeoutMs),
    });
    if (!response.ok) return false;
    const answer = transactionSchema.safeParse(await response.json());
    return answer.success && answer.data.txid === txid;
  } catch (error) {
    // No answer is no proof either way: the site is told that the outcome is not known.
    logger.warn('The network did not say whether it has the transaction', error);
    return false;
  }
}

async function responseFor(answer: Exclude<AnswerOnClose, { kind: 'answered' }>) {
  if (answer.kind === 'answer') return answer.response;
  for (let lookUp = 1; lookUp <= lookUps; lookUp++) {
    if (await isKnownToNetwork(answer.bitcoinUrl, answer.txid)) return answer.found;
    if (lookUp < lookUps) await delay(lookUpPauseMs);
  }
  return answer.unknown;
}

/** Gives the site the answer the page of a closed request window kept for it, if it kept one. */
async function answerClosedRequest(windowId: number) {
  const kept = await readAnswerOnClose(windowId);
  if (!kept) return;
  await forgetAnswerOnClose(windowId);
  if (kept.answer.kind === 'answered') return;
  await sendMessageToOriginatingFrame(kept.frame, await responseFor(kept.answer));
}

/** Registered as the service worker starts, so that a window closed after a restart is heard too. */
export function answerClosedRequests() {
  chrome.windows.onRemoved.addListener(windowId => {
    answerClosedRequest(windowId).catch(error =>
      logger.error('A closed request could not be answered', error)
    );
  });
}
