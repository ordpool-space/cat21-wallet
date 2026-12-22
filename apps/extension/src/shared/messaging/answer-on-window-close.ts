import { z } from 'zod';

import { logger } from '@shared/logger';

import type { OriginatingFrame } from './send-message-to-originating-frame';

/**
 * What the site hears when the window of its request closes. The background
 * keeps the person's rejection as it opens the window; the page of the request
 * keeps an answer of its own as soon as that one is no longer true, before each
 * step. The background reads both after the window is gone.
 */
const answerSchema = z.discriminatedUnion('kind', [
  // The site has its answer.
  z.object({ kind: z.literal('answered') }),
  z.object({ kind: z.literal('answer'), response: z.unknown() }),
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

const frameSchema = z.object({ documentId: z.string(), tabId: z.number() });
const pageNoteSchema = z.object({
  stage: z.enum(stages),
  frame: frameSchema,
  answer: answerSchema,
});
const rejectionSchema = z.object({
  frame: frameSchema,
  response: z.unknown(),
  /** The answer when the page kept a note that cannot be read. */
  ifUnreadable: z.unknown(),
});
type Rejection = z.infer<typeof rejectionSchema>;

/* Kept in the browser's session storage, which outlives the window and the
 * service worker. Two keys per window, so that the background and the page
 * never write over each other. */
const rejectionPrefix = 'reject-on-close-';
const notePrefix = 'answer-on-close-';

async function keyOfThisWindow() {
  const { id } = await chrome.windows.getCurrent();
  if (id === undefined) throw new Error('This page is in no window.');
  return `${notePrefix}${id}`;
}

async function readKey(key: string): Promise<unknown> {
  const stored = await chrome.storage.session.get(key);
  return stored[key];
}

/** The windows whose answer is out and could not be recorded, while their page is loaded. */
const answeredUnrecorded = new Set<string>();

let lastChange: Promise<unknown> = Promise.resolve();
/** One change after the other, so that each one sees what the one before it kept. */
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const result = lastChange.then(change);
  // The caller hears of a failure through `result`; the next change does not wait on it.
  lastChange = result.catch(() => undefined);
  return result;
}

async function stageOf(key: string): Promise<number> {
  const note = pageNoteSchema.safeParse(await readKey(key));
  return note.success ? stages.indexOf(note.data.stage) : -1;
}

/**
 * For the page of a request: from here on, closing its window gives the site
 * this answer. The note of a later stage stays as it is.
 */
export function keepAnswerOnClose(
  stage: RequestStage,
  frame: OriginatingFrame,
  answer: AnswerOnClose
) {
  return inTurn(async () => {
    const key = await keyOfThisWindow();
    if ((await stageOf(key)) > stages.indexOf(stage)) return;
    if (stage === 'answered') answeredUnrecorded.add(key);
    await chrome.storage.session.set({ [key]: { stage, frame, answer } });
    answeredUnrecorded.delete(key);
  });
}

/** Why a request takes no approval any more: the site has its answer, or it was approved before. */
export type RequestEnd = 'answered' | 'approved';

async function endOf(key: string): Promise<RequestEnd | null> {
  if (answeredUnrecorded.has(key)) return 'answered';
  const stored = await readKey(key);
  if (stored === undefined) return null;
  const note = pageNoteSchema.safeParse(stored);
  // Nobody knows how far the request of an unreadable note is, so it is not approved again.
  if (!note.success) return 'approved';
  if (note.data.stage === 'refused') return null;
  return note.data.stage === 'answered' ? 'answered' : 'approved';
}

/** For the page of a request: whether it ended, also before the page was loaded again. */
export function readRequestEnd() {
  return inTurn(async () => endOf(await keyOfThisWindow()));
}

/**
 * For the page of a request: takes its one approval and keeps the answer for a
 * window closed from here on. A request that ended takes none, and the end is
 * the result.
 */
export function takeApproval(frame: OriginatingFrame, answer: AnswerOnClose) {
  return inTurn(async () => {
    const key = await keyOfThisWindow();
    const end = await endOf(key);
    if (end === null) {
      const stage: RequestStage = 'approved';
      await chrome.storage.session.set({ [key]: { stage, frame, answer } });
    }
    return end;
  });
}

/** For the page of a request: it refuses no longer, so closing its window is a rejection again. */
export function withdrawRefusalOnClose() {
  return inTurn(async () => {
    const key = await keyOfThisWindow();
    if ((await stageOf(key)) > stages.indexOf('refused')) return;
    await chrome.storage.session.remove(key);
  });
}

/** For the background, as it opens a window: closing it is the person's rejection. */
export async function keepRejectionOnClose(windowId: number, rejection: Rejection) {
  await chrome.storage.session.set({ [`${rejectionPrefix}${windowId}`]: rejection });
}

interface ClosedRequest {
  frame: OriginatingFrame;
  answer: AnswerOnClose;
}

/** For the background: what the site of a closed window hears, or `null` when nothing was kept. */
export async function readAnswerOnClose(windowId: number): Promise<ClosedRequest | null> {
  const stored = await readKey(`${notePrefix}${windowId}`);
  const rejection = rejectionSchema.safeParse(await readKey(`${rejectionPrefix}${windowId}`));
  if (stored !== undefined) {
    const note = pageNoteSchema.safeParse(stored);
    if (note.success) return note.data;
    logger.error('The kept answer of a request cannot be read', note.error);
  }
  if (!rejection.success) return null;
  const { frame, response, ifUnreadable } = rejection.data;
  return {
    frame,
    answer: { kind: 'answer', response: stored === undefined ? response : ifUnreadable },
  };
}

export async function forgetAnswerOnClose(windowId: number) {
  await chrome.storage.session.remove([
    `${notePrefix}${windowId}`,
    `${rejectionPrefix}${windowId}`,
  ]);
}

/** The windows something is kept for that are not open any more. */
export async function closedWindowsWithAnswer(): Promise<number[]> {
  const kept = Object.keys(await chrome.storage.session.get(null)).flatMap(key => {
    const prefix = [notePrefix, rejectionPrefix].find(start => key.startsWith(start));
    return prefix ? [Number(key.slice(prefix.length))] : [];
  });
  const open = new Set((await chrome.windows.getAll()).map(({ id }) => id));
  return [...new Set(kept)].filter(windowId => !open.has(windowId));
}
