import { z } from 'zod';

import { delay } from '@leather.io/utils';

import { logger } from '@shared/logger';
import {
  type AnswerOnClose,
  deliverKeptAnswer,
  forgetRequest,
  keepWindowOfRequest,
  keptRequests,
  readAnswerOnClose,
  removeNotesWithoutRequest,
  requestsOfDocument,
  withRequest,
} from '@shared/messaging/answer-on-window-close';
import type { OriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';

import {
  giveUndelivered,
  giveUndeliveredOf,
  giveUndeliveredTo,
  isAnswerStored,
  isUnlocked,
  keepUndelivered,
  saysMayBeSent,
  sendAnswer,
} from './undelivered-answers';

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
    if (await isKnownToNetwork(answer.bitcoinUrl, answer.txid))
      return { isFound: true, response: answer.found };
    if (count < lookUps) await delay(lookUpPauseMs);
  }
  return { isFound: false, response: answer.unknown };
}

type KeptAnswer = NonNullable<Awaited<ReturnType<typeof readAnswerOnClose>>>;

function logUngiven(error: unknown) {
  logger.error('A kept answer was not given', error);
}

/**
 * The answer is stored apart from the request before the request goes, so a
 * service worker that stops in between answers after its next start. When it
 * cannot be stored, the request goes once its answer was delivered. Nobody waits
 * for that, because a page that was left may take the message never, and the
 * caller holds the lock of the request. Such a page is answered as it connects
 * again (`answerReturnedDocument`). While the wallet is locked, an answer is sent
 * once and not stored, unless it says that a transaction was or may have been sent.
 */
async function tell(key: string, { frame, origin }: KeptAnswer, response: unknown) {
  if (!saysMayBeSent(response) && !(await isUnlocked())) {
    void sendAnswer(frame, response);
    await forgetRequest(key);
    return;
  }
  try {
    await keepUndelivered(key, { ...frame, origin, response });
  } catch (error) {
    logger.error('The answer of a closed request was not stored', error);
    sendAnswer(frame, response)
      .then(isDone => (isDone ? forgetRequest(key) : undefined))
      .catch(logUngiven);
    return;
  }
  await forgetRequest(key);
  giveUndeliveredOf(key).catch(logUngiven);
}

/**
 * For a document of a site that is there, from its first load or because the
 * person went back to it: gives it the answers that did not reach it.
 */
export function answerReturnedDocument(frame: OriginatingFrame, origin: string) {
  giveKeptAnswers(frame, origin).catch(logUngiven);
}

async function giveKeptAnswers(frame: OriginatingFrame, origin: string) {
  // Runs for every page that loads, so the storage is read once.
  const stored = await chrome.storage.session.get(null);
  const requests = requestsOfDocument(frame, origin, stored);
  await Promise.all([
    giveUndeliveredTo(frame, origin, stored),
    ...requests.map(giveAnswerOfRequest),
  ]);
}

/** The page of an open window gives its answer itself, or gave it while the site was left. */
async function giveAnswerOfRequest({ key, windowId }: { key: string; windowId?: number }) {
  if (await isAnswerStored(key)) return;
  if (windowId !== undefined && !(await openWindows()).has(windowId)) answer([key]);
  else await deliverKeptAnswer(key);
}

/**
 * Gives the site of a closed window the answer kept for it. A page that still
 * runs takes no step meanwhile, except while the network is asked: an answer
 * the page gave then is the one that counts, unless it says that the outcome is
 * not known and the network has the transaction.
 */
async function answerClosedRequest(key: string) {
  const open = await withRequest(key, async () => {
    if (await isAnswerStored(key)) {
      await forgetRequest(key);
      return null;
    }
    const kept = await readAnswerOnClose(key);
    if (!kept) return null;
    if (kept.answer.kind === 'look-up') return kept.answer;
    if (kept.answer.kind === 'answer') await tell(key, kept, kept.answer.response);
    else await forgetRequest(key);
    return null;
  });
  if (!open) return;
  const { isFound, response } = await lookUp(open);
  await withRequest(key, async () => {
    const kept = await readAnswerOnClose(key);
    if (!kept) return;
    if (kept.answer.kind === 'answered') await forgetRequest(key);
    else if (kept.answer.kind === 'answer' && !(isFound && kept.answer.isOutcomeUnknown))
      await tell(key, kept, kept.answer.response);
    else await tell(key, kept, response);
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

/** None in a browser that does not name them, so that no request waits for good. */
async function openPages() {
  if (!('getContexts' in chrome.runtime)) return [];
  return await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] });
}

/**
 * Finds the window of a request by the address of its page, which carries the
 * key. One that no page carries is answered: its window is gone.
 */
async function followLeftWindows() {
  if ((await requestsWithoutWindow()).length === 0) return;
  const pages = await openPages();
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
  giveUndelivered().catch(logUngiven);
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
