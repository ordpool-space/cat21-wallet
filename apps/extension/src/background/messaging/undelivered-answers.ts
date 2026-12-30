import { z } from 'zod';

import { delay } from '@leather.io/utils';

import { logger } from '@shared/logger';
import {
  type AnswerOnClose,
  forgetRequest,
  isNameOfRequest,
  keptRequests,
  keysOfRequests,
  readAnswerOnClose,
  withRequest,
} from '@shared/messaging/answer-on-window-close';
import {
  type OriginatingFrame,
  sendMessageToOriginatingFrame,
} from '@shared/messaging/send-message-to-originating-frame';
import { RpcErrorMessage } from '@shared/rpc/methods/validation.utils';

/**
 * The answers on their way to the site. The browser keeps a page the person
 * left for the way back, and the page goes on where it was once it is shown
 * again, with its request still waiting. A message to it neither arrives nor
 * fails at once. So an answer is stored before it is sent, and stays until
 * that same document has it or its tab is closed, but no longer than `undeliveredMs`.
 */
const prefix = 'undelivered-answer-';

/** @knipignore -- pinned by undelivered-answers.spec.ts */
export const undeliveredLimit = 100;

/**
 * As long as Chrome keeps a page that was left, "3 minutes (from 10 minutes used
 * for pages which don't use Cache-Control: no-store)":
 * https://developer.chrome.com/docs/web-platform/bfcache-ccns
 * The page was left before its answer was kept, so it is gone by then.
 * @knipignore -- pinned by undelivered-answers.spec.ts
 */
export const undeliveredMs = 10 * 60 * 1_000;

/**
 * How long the removal of the wallet waits for the pages that are there to take
 * their answers: "about the limit for the user's flow of thought to stay
 * uninterrupted", https://www.nngroup.com/articles/response-times-3-important-limits/
 * A page that was left takes none before the person is back, whatever the time.
 * @knipignore -- pinned by answer-closed-request.spec.ts
 */
export const removalWaitMs = 1_000;

const undeliveredSchema = z.object({
  documentId: z.string(),
  tabId: z.number(),
  /** Without one, the answer is sent, and not again when the page is back. */
  origin: z.string().optional(),
  response: z.unknown(),
  keptAt: z.number(),
});
type Undelivered = z.infer<typeof undeliveredSchema>;
type Stored = Undelivered & { name: string };

const transactionSchema = z.object({ txid: z.string() });
const mayBeSentSchema = z.union([
  z.object({ result: transactionSchema }),
  z.object({ error: z.object({ data: transactionSchema }) }),
  z.object({ error: z.object({ message: z.literal(RpcErrorMessage.SendingOutcomeUnknown) }) }),
]);
/** Whether the site learns from the answer that a transaction was or may have been sent. */
export function saysMayBeSent(response: unknown) {
  return mayBeSentSchema.safeParse(response).success;
}

const errorSchema = z.object({ error: z.object({}) });
/** Whether the answer is an error after which nothing was sent. */
function isRefusal(answer: Undelivered) {
  return errorSchema.safeParse(answer.response).success && !saysMayBeSent(answer.response);
}

function undeliveredIn(stored: Record<string, unknown>): Stored[] {
  return Object.entries(stored).flatMap(([name, entry]) => {
    if (!name.startsWith(prefix)) return [];
    const read = undeliveredSchema.safeParse(entry);
    return read.success ? [{ ...read.data, name }] : [];
  });
}

async function readUndelivered() {
  return undeliveredIn(await chrome.storage.session.get(null));
}

/** Whether an answer of the request is stored, so that the request itself gives none any more. */
export async function isAnswerStored(key: string) {
  return (await readUndelivered()).some(({ name }) => name === `${prefix}${key}`);
}

/**
 * A worker can stop between storing the answer and removing its request. So the
 * request goes before its answer does, and gives no second one.
 */
async function remove(answers: Stored[]) {
  await Promise.all(answers.map(({ name }) => forgetRequest(name.slice(prefix.length))));
  await chrome.storage.session.remove(answers.map(({ name }) => name));
}

/**
 * A tab is closed when the browser lists its tabs and this one is not among
 * them. An error of the browser says nothing about the tab, so the answer
 * stays; its time ends it.
 */
async function isTabOpen(tabId: number) {
  try {
    return (await chrome.tabs.query({})).some(({ id }) => id === tabId);
  } catch (error) {
    logger.error('The browser did not say which tabs are open', error);
    return true;
  }
}

/**
 * Never rejects or throws. Says whether the answer is done with: the document
 * has it, or is gone with its tab. In an open tab a message that failed says
 * nothing: those to a page that was left fail as the person goes on in the tab,
 * and the browser can show that page again.
 */
export async function sendAnswer(frame: OriginatingFrame, response: unknown) {
  try {
    await sendMessageToOriginatingFrame(frame, response);
    return true;
  } catch (error) {
    logger.error('The site of a request cannot be reached', error);
    return !(await isTabOpen(frame.tabId));
  }
}

function isOver({ keptAt }: Undelivered) {
  return Date.now() - keptAt >= undeliveredMs;
}

/** Sends the answers a last time, for a page that is there after all, and waits for nobody. */
async function end(answers: Stored[]) {
  for (const { documentId, tabId, response } of answers) {
    void sendAnswer({ documentId, tabId }, response);
  }
  await remove(answers);
}

/** Above the limit the oldest refusal goes first, and any other answer only after the last. */
async function endAboveLimit() {
  const kept = await readUndelivered();
  if (kept.length <= undeliveredLimit) return;
  const inOrder = kept.sort(
    (a, b) => Number(isRefusal(b)) - Number(isRefusal(a)) || a.keptAt - b.keptAt
  );
  const ended = inOrder.slice(0, kept.length - undeliveredLimit);
  logger.error('Too many answers wait for their page, so some went', { count: ended.length });
  await end(ended);
}

/** An answer that did not arrive stays, for the page to connect again. */
async function give(answer: Stored) {
  if (isOver(answer)) return await end([answer]);
  const { documentId, tabId, response } = answer;
  if (await sendAnswer({ documentId, tabId }, response)) await remove([answer]);
}

/** For a worker that runs that long; any other one looks at its start and as a page connects. */
function endInTime(name: string) {
  setTimeout(() => {
    readUndelivered()
      .then(kept => end(kept.filter(answer => answer.name === name)))
      .catch(error => logger.error('A kept answer did not end in time', error));
  }, undeliveredMs);
}

/** Keeps the answer under the key of its request, for the document that asked. */
export async function keepUndelivered(key: string, answer: Omit<Undelivered, 'keptAt'>) {
  await chrome.storage.session.set({ [`${prefix}${key}`]: { ...answer, keptAt: Date.now() } });
  await endAboveLimit();
  endInTime(`${prefix}${key}`);
}

/** The storage can fail once. What fails a second time rejects. */
async function twice<T>(step: () => Promise<T>) {
  try {
    return await step();
  } catch (error) {
    logger.error('The session storage failed, so it is asked again', error);
    return await step();
  }
}

/** For a wallet that ends: never rejects, so that locking and removing it go on. */
async function tryToDrop(drop: () => Promise<void>) {
  try {
    await drop();
  } catch (error) {
    logger.error('The kept answers were not dropped', error);
  }
}

function staysOnLock(answer: AnswerOnClose) {
  return answer.kind === 'look-up' || (answer.kind === 'answer' && saysMayBeSent(answer.response));
}

/**
 * A request whose window is closed and that is there still, because its answer
 * could not be stored or is about to be. The change waits for the one that stores
 * it, so `dropUndeliveredOnLock` finds that answer afterwards.
 */
async function dropClosedRequestOnLock(key: string) {
  await withRequest(key, async () => {
    const request = (await keptRequests()).find(kept => kept.key === key);
    if (request?.windowId === undefined) return;
    const { windowId } = request;
    if ((await chrome.windows.getAll()).some(({ id }) => id === windowId)) return;
    const kept = await readAnswerOnClose(key);
    if (!kept || staysOnLock(kept.answer)) return;
    if (kept.answer.kind === 'answer' && !(await isAnswerStored(key)))
      void sendAnswer(kept.frame, kept.answer.response);
    await forgetRequest(key);
  });
}

/**
 * For a wallet that was locked: only what tells a site that its transaction may
 * be sent stays. A request whose window is open goes on once the wallet is
 * unlocked; when the window closes before, nothing is stored (`isUnlocked`).
 */
export async function dropUndeliveredOnLock() {
  await tryToDrop(async () => {
    const keys = await twice(keysOfRequests);
    await Promise.all(keys.map(key => tryToDrop(() => twice(() => dropClosedRequestOnLock(key)))));
  });
  await tryToDrop(() =>
    twice(async () => {
      const kept = await readUndelivered();
      await remove(kept.filter(({ response }) => !saysMayBeSent(response)));
    })
  );
}

/** What a site hears of a request nobody goes on with. */
function lastAnswer(answer: AnswerOnClose) {
  if (answer.kind === 'answered') return null;
  return { response: answer.kind === 'look-up' ? answer.unknown : answer.response };
}

/**
 * For a wallet that was removed: every request ends, also one whose window is
 * open, and nothing of any stays. A page that is there hears its answer before
 * that answer is deleted, as long as `removalWaitMs` at most for all of them.
 */
export async function dropUndelivered() {
  const isOverdue = delay(removalWaitMs);
  function giveInTime(frame: OriginatingFrame, response: unknown) {
    return Promise.race([sendAnswer(frame, response), isOverdue]);
  }
  /** What the site hears still, or `null` when another answer is stored for it. */
  async function readLast(key: string) {
    const kept = await readAnswerOnClose(key);
    const last = kept && !(await isAnswerStored(key)) ? lastAnswer(kept.answer) : null;
    return kept && last ? { frame: kept.frame, response: last.response } : null;
  }
  async function endRequest(key: string) {
    await withRequest(key, async () => {
      try {
        const last = await twice(() => readLast(key));
        if (last) await giveInTime(last.frame, last.response);
      } finally {
        await forgetRequest(key);
      }
    });
  }
  const ended = new Set<string>();
  async function endRequests() {
    const keys = (await keysOfRequests()).filter(key => !ended.has(key));
    for (const key of keys) ended.add(key);
    await Promise.all(keys.map(key => tryToDrop(() => endRequest(key))));
  }
  async function giveStored() {
    const stored = await readUndelivered();
    await Promise.all(
      stored.map(({ documentId, tabId, response }) => giveInTime({ documentId, tabId }, response))
    );
  }
  /** By name, so that one nobody can read goes too, and one that could not be removed before. */
  async function sweep() {
    // One that came meanwhile hears its answer as well.
    await endRequests();
    const names = Object.keys(await chrome.storage.session.get(null));
    await chrome.storage.session.remove(
      names.filter(name => name.startsWith(prefix) || isNameOfRequest(name))
    );
  }
  await tryToDrop(() => twice(endRequests));
  await tryToDrop(() => twice(giveStored));
  await tryToDrop(() => twice(sweep));
}

/** Until `background.ts` says how to ask, the wallet counts as locked. */
let askIsUnlocked: (() => Promise<boolean>) | null = null;

/** Key access is the one that knows, and `background.ts` the one that builds it. */
export function askLockWith(ask: () => Promise<boolean>) {
  askIsUnlocked = ask;
}

/** Whether the wallet is unlocked. One nobody can ask about is locked. */
export async function isUnlocked() {
  try {
    return askIsUnlocked !== null && (await askIsUnlocked());
  } catch (error) {
    logger.error('The session could not be read, so the wallet counts as locked', error);
    return false;
  }
}

/** Sends every kept answer, each one to the document that asked. */
export async function giveUndelivered() {
  await Promise.all((await readUndelivered()).map(give));
}

/** Sends the answer of one request. */
export async function giveUndeliveredOf(key: string) {
  const kept = await readUndelivered();
  await Promise.all(kept.filter(({ name }) => name === `${prefix}${key}`).map(give));
}

/**
 * Gives a document that is shown again, and no other one, what was kept for it.
 * Both parts of its name come from the browser (`port.sender`). The answers
 * whose time is over go as well. `stored` is all the session storage has.
 */
export async function giveUndeliveredTo(
  { documentId }: OriginatingFrame,
  origin: string,
  stored: Record<string, unknown>
) {
  const kept = undeliveredIn(stored);
  function isOfDocument(answer: Undelivered) {
    return answer.documentId === documentId && answer.origin === origin;
  }
  await Promise.all(kept.filter(answer => isOfDocument(answer) || isOver(answer)).map(give));
}
