import { z } from 'zod';

import { logger } from '@shared/logger';

import {
  type OriginatingFrame,
  sendMessageToOriginatingFrame,
} from './send-message-to-originating-frame';

/** The page of a request finds its key under this name in its address. */
export const requestKeyParam = 'requestKey';

/**
 * What the site hears when the window of its request closes. The background
 * keeps the request, with the person's rejection, before it opens the window;
 * the page of the request keeps an answer of its own as soon as that one is no
 * longer true, before each step. The background reads both after the window is
 * gone, and removes both once the site has its answer. An answer the page gives
 * itself is kept the same way until it is delivered. A request that is not
 * kept is over.
 */
const answerSchema = z.discriminatedUnion('kind', [
  // The answer was delivered to the site.
  z.object({ kind: z.literal('answered') }),
  z.object({
    kind: z.literal('answer'),
    response: z.unknown(),
    /** It says that nobody knows whether the transaction was sent; the network may know better. */
    isOutcomeUnknown: z.boolean().optional(),
  }),
  // The transaction may be on its way: the network says which answer is true.
  z.object({
    kind: z.literal('look-up'),
    bitcoinUrl: z.string(),
    txid: z.string(),
    found: z.unknown(),
    unknown: z.unknown(),
  }),
]);

export type AnswerOnClose = z.infer<typeof answerSchema>;

/** How far a request is, in order. */
const stages = ['refused', 'approved', 'signed', 'sending', 'answered'] as const;
type RequestStage = (typeof stages)[number];

const noteSchema = z.object({
  stage: z.enum(stages),
  answer: answerSchema,
  /** The window of the page that keeps it. */
  windowId: z.number(),
});
const requestSchema = z.object({
  frame: z.object({ documentId: z.string(), tabId: z.number() }),
  /** Of the document, for an answer it takes only once it is there again. */
  origin: z.string().optional(),
  /** The person's rejection. */
  response: z.unknown(),
  /** The answer when the page kept a note that cannot be read. */
  ifUnreadable: z.unknown(),
  /** The window it was opened in, from the moment the background or its page has kept it. */
  windowId: z.number().optional(),
});
type KeptRequest = z.infer<typeof requestSchema>;

/* Kept in the browser's session storage, which outlives the window and the
 * service worker, and ends with the browser. Two entries per request: the
 * request itself, and the note of its page. The key is made for
 * each request, because a site chooses the id of its requests itself. */
const requestPrefix = 'open-request-';
const notePrefix = 'request-note-';

/**
 * One change of a request after the other, over all pages and the service
 * worker, so that each one sees what the one before it kept.
 */
export async function withRequest<T>(key: string, change: () => Promise<T>): Promise<T> {
  return await navigator.locks.request(`${requestPrefix}${key}`, change);
}

async function readEntry(name: string): Promise<unknown> {
  const stored = await chrome.storage.session.get(name);
  return stored[name];
}

async function readRequest(key: string) {
  const request = requestSchema.safeParse(await readEntry(`${requestPrefix}${key}`));
  if (!request.success) return null;
  const stored = await readEntry(`${notePrefix}${key}`);
  if (stored === undefined) return { request: request.data, note: null };
  const note = noteSchema.safeParse(stored);
  if (note.success) return { request: request.data, note: note.data };
  logger.error('The kept answer of a request cannot be read', note.error);
  return { request: request.data, note: 'unreadable' as const };
}
type StoredRequest = NonNullable<Awaited<ReturnType<typeof readRequest>>>;

/** Nobody knows how far the request of an unreadable note is, so it counts as approved. */
function stageOf({ note }: StoredRequest): RequestStage {
  if (note === null) return 'refused';
  return note === 'unreadable' ? 'approved' : note.stage;
}

function windowOf({ request, note }: StoredRequest) {
  return request.windowId ?? (note === 'unreadable' ? undefined : note?.windowId);
}

async function thisWindow() {
  const { id } = await chrome.windows.getCurrent();
  if (id === undefined) throw new Error('This page is in no window.');
  return id;
}

/**
 * Why a page takes no approval for its request: the site has its answer, it was
 * approved before, another window has it, or it is kept no longer.
 */
export type RequestEnd = 'answered' | 'approved' | 'elsewhere' | 'gone';

async function endOf(stored: StoredRequest | null): Promise<RequestEnd | null> {
  if (!stored) return 'gone';
  const stage = stageOf(stored);
  if (stage === 'answered') return 'answered';
  if (await isElsewhere(stored)) return 'elsewhere';
  return stage === 'refused' ? null : 'approved';
}

/** For the page of a request: whether it takes an approval, also after the page was loaded again. */
export function readRequestEnd(key: string) {
  return withRequest(key, async () => endOf(await readRequest(key)));
}

async function writeNote(key: string, stage: RequestStage, answer: AnswerOnClose) {
  const note = { stage, answer, windowId: await thisWindow() };
  await chrome.storage.session.set({ [`${notePrefix}${key}`]: note });
}

/**
 * For the page of a request: takes its one approval and keeps the answer for a
 * window closed from here on. A request that ended takes none, and the end is
 * the result.
 */
export function takeApproval(key: string, answer: AnswerOnClose) {
  return withRequest(key, async () => {
    const end = await endOf(await readRequest(key));
    if (end === null) await writeNote(key, 'approved', answer);
    return end;
  });
}

/** Whether another window than this one has the request. */
async function isElsewhere(stored: StoredRequest) {
  const windowId = windowOf(stored);
  return windowId !== undefined && windowId !== (await thisWindow());
}

/** Whether the site still waits for its answer. */
function isOpen(stored: StoredRequest | null): stored is StoredRequest {
  return stored !== null && stageOf(stored) !== 'answered';
}

/**
 * For the page of a request: from here on, closing its window gives the site
 * this answer. The note of a later stage stays as it is. Says whether the site
 * still waits for this page; when it does not, or when another window has the
 * request, nothing is kept and the step is not taken.
 */
export function keepAnswerOnClose(key: string, stage: RequestStage, answer: AnswerOnClose) {
  return withRequest(key, async () => {
    const stored = await readRequest(key);
    if (!isOpen(stored) || (await isElsewhere(stored))) return false;
    if (stages.indexOf(stageOf(stored)) <= stages.indexOf(stage)) {
      await writeNote(key, stage, answer);
    }
    return true;
  });
}

/**
 * For the page of a request, before it answers: from here on the request is
 * over, and this answer is kept until it is delivered (`answerDelivered`), so a
 * page that ends in between leaves it to the background. Says whether this
 * answer is the one the site gets; a page in another window than the request
 * gives none. When the answer cannot be written, a request that was approved
 * keeps what it has, which is true still and takes no second approval; one that
 * was not is removed, which ends it too. When neither works, this rejects, and
 * the site hears the kept answer once the window is closed. An answer that the
 * outcome is not known says so, because the network may know it by then.
 */
export function takeAnswer(key: string, response: unknown, { isOutcomeUnknown = false } = {}) {
  return withRequest(key, async () => {
    const stored = await readRequest(key);
    if (!isOpen(stored) || (await isElsewhere(stored))) return false;
    try {
      const known = { kind: 'answer', response } as const;
      await writeNote(key, 'answered', isOutcomeUnknown ? { ...known, isOutcomeUnknown } : known);
    } catch (error) {
      logger.error('The answer of the request was not recorded', error);
      if ((await endOf(stored)) === null) await forgetRequest(key);
    }
    return true;
  });
}

/** For the page of a request, once the document of the site has the message with its answer. */
export function answerDelivered(key: string) {
  return withRequest(key, async () => {
    const stored = await readRequest(key);
    if (!stored) return;
    // The answer could not be recorded, so nothing says that the request is over.
    if (isOpen(stored)) await forgetRequest(key);
    else await writeNote(key, 'answered', { kind: 'answered' });
  });
}

/**
 * For the page of a request, as it loads: gives the site the answer an earlier
 * load of the page recorded and did not deliver. The site may get it twice; its
 * provider takes the first.
 */
export async function deliverKeptAnswer(key: string) {
  const stored = await readRequest(key);
  if (!stored || stored.note === null || stored.note === 'unreadable') return;
  const { stage, answer } = stored.note;
  if (stage !== 'answered' || answer.kind !== 'answer') return;
  await sendMessageToOriginatingFrame(stored.request.frame, answer.response);
  await answerDelivered(key);
}

/** For the page of a request: it refuses no longer, so closing its window is a rejection again. */
export function withdrawRefusalOnClose(key: string) {
  return withRequest(key, async () => {
    const stored = await readRequest(key);
    if (!stored?.note || stored.note === 'unreadable' || stored.note.stage !== 'refused') return;
    if (await isElsewhere(stored)) return;
    await chrome.storage.session.remove(`${notePrefix}${key}`);
  });
}

/** For the background: closing the window of the request is the person's rejection. */
export async function keepRequest(key: string, request: KeptRequest) {
  await chrome.storage.session.set({ [`${requestPrefix}${key}`]: request });
}

/** For the background, once the browser has named the window of a request. */
export function keepWindowOfRequest(key: string, windowId: number) {
  return withRequest(key, async () => {
    const stored = await readRequest(key);
    if (!stored) return;
    await chrome.storage.session.set({
      [`${requestPrefix}${key}`]: { ...stored.request, windowId },
    });
  });
}

/**
 * For the page of a request, as it loads: its window has the request when none
 * is kept yet. The background finds it there also when it stopped before it
 * could keep the window itself.
 */
export function keepOwnWindowOfRequest(key: string) {
  return withRequest(key, async () => {
    const stored = await readRequest(key);
    if (!stored || stored.request.windowId !== undefined) return;
    await chrome.storage.session.set({
      [`${requestPrefix}${key}`]: { ...stored.request, windowId: await thisWindow() },
    });
  });
}

/** For the background: what the site of a closed window hears, or `null` when nothing is kept. */
export async function readAnswerOnClose(key: string) {
  const stored = await readRequest(key);
  if (!stored) return null;
  const { request, note } = stored;
  const { frame, origin } = request;
  function answerOf(): AnswerOnClose {
    if (note === 'unreadable')
      return { kind: 'answer', response: request.ifUnreadable, isOutcomeUnknown: true };
    return note?.answer ?? { kind: 'answer', response: request.response };
  }
  return { frame, origin, answer: answerOf() };
}

/** Removes a request the site has its answer for. Without it, no page can approve it. */
export async function forgetRequest(key: string) {
  await chrome.storage.session.remove([`${notePrefix}${key}`, `${requestPrefix}${key}`]);
}

function keysIn(stored: Record<string, unknown>, prefix: string) {
  const names = Object.keys(stored);
  return names.flatMap(name => (name.startsWith(prefix) ? [name.slice(prefix.length)] : []));
}

async function storedKeys(prefix: string) {
  return keysIn(await chrome.storage.session.get(null), prefix);
}

/** For the background: the requests of a document that is there, in all the session storage has. */
export function requestsOfDocument(
  { documentId }: OriginatingFrame,
  origin: string,
  stored: Record<string, unknown>
) {
  return keysIn(stored, requestPrefix).flatMap(key => {
    const request = requestSchema.safeParse(stored[`${requestPrefix}${key}`]);
    if (!request.success) return [];
    const { frame, windowId } = request.data;
    if (frame.documentId !== documentId || request.data.origin !== origin) return [];
    return [{ key, windowId }];
  });
}

/** Whether a request or a note is stored under the name. */
export function isNameOfRequest(name: string) {
  return name.startsWith(requestPrefix) || name.startsWith(notePrefix);
}

/** Every key a request or a note is stored under, also one that cannot be read. */
export async function keysOfRequests() {
  const stored = await chrome.storage.session.get(null);
  return [...new Set([...keysIn(stored, requestPrefix), ...keysIn(stored, notePrefix)])];
}

/** Every kept request, with its window when that is known. */
export async function keptRequests() {
  const keys = await storedKeys(requestPrefix);
  return await Promise.all(
    keys.map(async key => {
      const stored = await readRequest(key);
      return { key, windowId: stored ? windowOf(stored) : undefined };
    })
  );
}

/**
 * Removes the notes no request belongs to: what a page that is gone was still
 * writing can reach the storage after its request was removed.
 */
export async function removeNotesWithoutRequest() {
  const keys = await storedKeys(notePrefix);
  await Promise.all(
    keys.map(key =>
      withRequest(key, async () => {
        if ((await readRequest(key)) === null) await forgetRequest(key);
      })
    )
  );
}
