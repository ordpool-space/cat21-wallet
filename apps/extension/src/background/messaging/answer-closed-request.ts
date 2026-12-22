import { z } from 'zod';

import { delay } from '@leather.io/utils';

import { logger } from '@shared/logger';
import {
  type AnswerOnClose,
  closedWindowsWithAnswer,
  forgetAnswerOnClose,
  keepRejectionOnClose,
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

/**
 * Gives the site of a closed window the answer kept for it. The note goes once
 * the answer is on its way, so a service worker that stops before that answers
 * after its next start.
 */
async function answerClosedRequest(windowId: number) {
  const kept = await readAnswerOnClose(windowId);
  // Its rejection may be on the way into the storage, so nothing is removed.
  if (!kept) return;
  if (kept.answer.kind === 'answered') return forgetAnswerOnClose(windowId);
  const response = await responseFor(kept.answer);
  await Promise.all([
    sendMessageToOriginatingFrame(kept.frame, response),
    forgetAnswerOnClose(windowId),
  ]);
}

/** The answer under way of each window, so that one after the other finds what is left to say. */
const answering = new Map<number, Promise<void>>();

function answerOnce(windowId: number) {
  const answered = (answering.get(windowId) ?? Promise.resolve())
    .then(() => answerClosedRequest(windowId))
    .catch(error => logger.error('A closed request could not be answered', error))
    .finally(() => {
      if (answering.get(windowId) === answered) answering.delete(windowId);
    });
  answering.set(windowId, answered);
}

/** Answers every request whose window is gone and that something is still kept for. */
async function answerWhatIsLeft() {
  try {
    (await closedWindowsWithAnswer()).forEach(answerOnce);
  } catch (error) {
    logger.error('The kept answers could not be read', error);
  }
}

/**
 * Registered as the service worker starts, so that a window closed after a
 * restart is heard too. Answers also what a stopped worker left behind.
 */
export function answerClosedRequests() {
  chrome.windows.onRemoved.addListener(answerOnce);
  void answerWhatIsLeft();
}

/**
 * Keeps the person's rejection for the window that has just opened. One that
 * closed before the rejection was stored is answered right after.
 */
export async function keepRejectionOfWindow(
  ...[windowId, rejection]: Parameters<typeof keepRejectionOnClose>
) {
  await keepRejectionOnClose(windowId, rejection);
  await answerWhatIsLeft();
}
