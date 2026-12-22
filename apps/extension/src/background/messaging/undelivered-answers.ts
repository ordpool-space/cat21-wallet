import { z } from 'zod';

import { logger } from '@shared/logger';
import {
  type OriginatingFrame,
  sendMessageToOriginatingFrame,
} from '@shared/messaging/send-message-to-originating-frame';

/**
 * The answers on their way to the site. The browser keeps a page the person
 * left for the way back, and the page goes on where it was once it is shown
 * again, with its request still waiting. A message to it neither arrives nor
 * fails meanwhile. So an answer is stored before it is sent, and stays until
 * that same document has it or is gone.
 */
const prefix = 'undelivered-answer-';

/** @knipignore -- pinned by undelivered-answers.spec.ts */
export const undeliveredLimit = 100;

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

const errorSchema = z.object({
  error: z.object({ data: z.object({ txid: z.string().optional() }).optional() }),
});
/** Whether the answer is an error that names no transaction. */
function isRefusal({ response }: Undelivered) {
  const read = errorSchema.safeParse(response);
  return read.success && read.data.error.data?.txid === undefined;
}

async function readUndelivered(): Promise<Stored[]> {
  const stored = await chrome.storage.session.get(null);
  return Object.entries(stored).flatMap(([name, entry]) => {
    if (!name.startsWith(prefix)) return [];
    const read = undeliveredSchema.safeParse(entry);
    return read.success ? [{ ...read.data, name }] : [];
  });
}

/** Above the limit the oldest refusal goes first, and an answer with a result only after the last. */
async function removeAboveLimit() {
  const kept = await readUndelivered();
  if (kept.length <= undeliveredLimit) return;
  const inOrder = kept.sort(
    (a, b) => Number(isRefusal(b)) - Number(isRefusal(a)) || a.keptAt - b.keptAt
  );
  const removed = inOrder.slice(0, kept.length - undeliveredLimit);
  logger.error(`Too many answers wait for their page, so ${removed.length} went`);
  await chrome.storage.session.remove(removed.map(({ name }) => name));
}

/** Never rejects or throws; says whether the document has the message. */
export async function sendAnswer(frame: OriginatingFrame, response: unknown) {
  try {
    await sendMessageToOriginatingFrame(frame, response);
    return true;
  } catch (error) {
    logger.error('The site of a request cannot be reached', error);
    return false;
  }
}

/**
 * Ends once the document has the answer or is gone. The first message can fail
 * because the page was left again; to such a page the second one stays open.
 */
async function give({ name, documentId, tabId, response }: Stored) {
  const frame = { documentId, tabId };
  if (!(await sendAnswer(frame, response))) await sendAnswer(frame, response);
  await chrome.storage.session.remove(name);
}

/** Keeps the answer under the key of its request, for the document that asked. */
export async function keepUndelivered(key: string, answer: Omit<Undelivered, 'keptAt'>) {
  // One after the other, so that the count holds.
  await navigator.locks.request('undelivered-answers', async () => {
    await chrome.storage.session.set({ [`${prefix}${key}`]: { ...answer, keptAt: Date.now() } });
    await removeAboveLimit();
  });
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

/** Gives a document that is shown again, and no other one, what was kept for it. */
export async function giveUndeliveredTo({ documentId }: OriginatingFrame, origin: string) {
  const kept = await readUndelivered();
  await Promise.all(
    kept.filter(answer => answer.documentId === documentId && answer.origin === origin).map(give)
  );
}
