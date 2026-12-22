import { z } from 'zod';

import type { OriginatingFrame } from './send-message-to-originating-frame';

/**
 * What the site hears when the window of its request closes, once "the person
 * rejected" is no longer true. The page of the request keeps it up to date
 * before each step; the background reads it after the window is gone.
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

const recordSchema = z.object({
  frame: z.object({ documentId: z.string(), tabId: z.number() }),
  answer: answerSchema,
});

/** Kept in the browser's session storage, which outlives the window and the service worker. */
function keyOf(windowId: number) {
  return `answer-on-close-${windowId}`;
}

async function keyOfThisWindow() {
  const { id } = await chrome.windows.getCurrent();
  if (id === undefined) throw new Error('This page is in no window.');
  return keyOf(id);
}

/** For the page of a request: from here on, closing its window gives the site this answer. */
export async function setAnswerOnClose(frame: OriginatingFrame, answer: AnswerOnClose) {
  await chrome.storage.session.set({ [await keyOfThisWindow()]: { frame, answer } });
}

/** For the page of a request: closing its window is the person's rejection again. */
export async function clearAnswerOnClose() {
  await chrome.storage.session.remove(await keyOfThisWindow());
}

/** For the background: the answer kept for a window, or `null` when its page kept none. */
export async function readAnswerOnClose(windowId: number) {
  const key = keyOf(windowId);
  const stored = await chrome.storage.session.get(key);
  if (stored[key] === undefined) return null;
  return recordSchema.parse(stored[key]);
}

export async function forgetAnswerOnClose(windowId: number) {
  await chrome.storage.session.remove(keyOf(windowId));
}
