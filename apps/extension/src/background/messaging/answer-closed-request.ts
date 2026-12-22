import { z } from 'zod';

import { delay } from '@leather.io/utils';

import { logger } from '@shared/logger';
import {
  type AnswerOnClose,
  forgetRequest,
  keepWindowOfRequest,
  keptRequests,
  readAnswerOnClose,
  removeNotesWithoutRequest,
  withRequest,
} from '@shared/messaging/answer-on-window-close';
import {
  type OriginatingFrame,
  sendMessageToOriginatingFrame,
} from '@shared/messaging/send-message-to-originating-frame';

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

async function lookUp(answer: Extract<AnswerOnClose, { kind: 'look-up' }>) {
  for (let count = 1; count <= lookUps; count++) {
    if (await isKnownToNetwork(answer.bitcoinUrl, answer.txid)) return answer.found;
    if (count < lookUps) await delay(lookUpPauseMs);
  }
  return answer.unknown;
}

/** Never rejects or throws, so the request of a site that is gone is removed, too. */
async function send(frame: OriginatingFrame, response: unknown) {
  try {
    await sendMessageToOriginatingFrame(frame, response);
  } catch (error) {
    logger.error('The site of a closed request cannot be reached', error);
  }
}

/**
 * The request goes once its answer was delivered, so a service worker that
 * stops before that answers after its next start. It goes, too, when the
 * document that asked is gone: no other one may have the answer.
 */
async function tell(key: string, frame: OriginatingFrame, response: unknown) {
  await send(frame, response);
  await forgetRequest(key);
}

/**
 * Gives the site of a closed window the answer kept for it. A page that still
 * runs takes no step meanwhile, except while the network is asked: an answer
 * the page gave then is the one that counts.
 */
async function answerClosedRequest(key: string) {
  const open = await withRequest(key, async () => {
    const kept = await readAnswerOnClose(key);
    if (!kept) return null;
    if (kept.answer.kind === 'look-up') return kept.answer;
    if (kept.answer.kind === 'answer') await tell(key, kept.frame, kept.answer.response);
    else await forgetRequest(key);
    return null;
  });
  if (!open) return;
  const response = await lookUp(open);
  await withRequest(key, async () => {
    const kept = await readAnswerOnClose(key);
    if (!kept) return;
    if (kept.answer.kind === 'answered') await forgetRequest(key);
    else if (kept.answer.kind === 'answer') await tell(key, kept.frame, kept.answer.response);
    else await tell(key, kept.frame, response);
  });
}

function answer(keys: string[]) {
  for (const key of keys) {
    answerClosedRequest(key).catch(error =>
      logger.error('A closed request could not be answered', error)
    );
  }
}

/** The requests this worker opened, by window; the storage has them for the next one. */
const requestsOfWindow = new Map<number, string>();

/** The requests this worker opens or opened: it follows their windows itself. */
const openedHere = new Set<string>();

/** Called before the request is kept, so that no start of the worker takes it for a left one. */
export function openHere(key: string) {
  openedHere.add(key);
}

async function answerWindow(windowId: number) {
  const opened = requestsOfWindow.get(windowId);
  requestsOfWindow.delete(windowId);
  const kept = await keptRequests();
  answer([
    ...new Set([
      ...(opened === undefined ? [] : [opened]),
      ...kept.flatMap(request => (request.windowId === windowId ? [request.key] : [])),
    ]),
  ]);
}

async function openWindows() {
  return new Set((await chrome.windows.getAll()).map(({ id }) => id));
}

/** The requests a stopped worker opened, and whose window neither it nor their page has kept. */
async function requestsWithoutWindow() {
  const kept = await keptRequests();
  return kept.flatMap(({ key, windowId }) =>
    windowId === undefined && !openedHere.has(key) ? [key] : []
  );
}

/**
 * Finds the window of a request by the address of its page, which carries the
 * key. One that no page carries is answered: its window is gone.
 */
async function followLeftWindows() {
  if ((await requestsWithoutWindow()).length === 0) return;
  const pages = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.TAB],
  });
  // Read after the pages: one may keep its window and leave its address meanwhile.
  for (const key of await requestsWithoutWindow()) {
    const page = pages.find(({ documentUrl }) => documentUrl?.includes(key));
    if (page) await followWindowOfRequest(key, page.windowId);
    else answer([key]);
  }
}

/** Answers what a stopped worker left behind. */
async function answerWhatIsLeft() {
  const kept = await keptRequests();
  const open = await openWindows();
  answer(
    kept.flatMap(({ key, windowId }) => (windowId === undefined || open.has(windowId) ? [] : [key]))
  );
  await followLeftWindows();
}

function logUnread(error: unknown) {
  logger.error('The kept requests could not be read', error);
}

/**
 * Registered as the service worker starts, so that a window closed after a
 * restart is heard too.
 */
export function answerClosedRequests() {
  chrome.windows.onRemoved.addListener(windowId => {
    answerWindow(windowId).catch(logUnread);
  });
  answerWhatIsLeft().catch(logUnread);
  removeNotesWithoutRequest().catch(logUnread);
}

/**
 * Ties a kept request to the window the browser opened for it. A window that is
 * gone already is answered here, because its close event named no request yet.
 */
export async function followWindowOfRequest(key: string, windowId: number) {
  requestsOfWindow.set(windowId, key);
  try {
    await keepWindowOfRequest(key, windowId);
  } catch (error) {
    logger.error('The window of a request was not stored', error);
  }
  try {
    if (!(await openWindows()).has(windowId)) await answerWindow(windowId);
  } catch (error) {
    logUnread(error);
  }
}
