import { BroadcastNotSentError } from 'ordpool-sdk/core';

import { type SpendAttempt, type SpendOutcome, outpointsSpentBy } from './spent-outpoints';

interface SpendNotes {
  /** Notes the coins before the transaction is sent; a rejection sends nothing. */
  hold(attempt: SpendAttempt): Promise<void>;
  /** Notes what became of it, once an answer is in. It never rejects. */
  settle(attempt: SpendAttempt, outcome: SpendOutcome | 'refused'): Promise<void> | void;
}

/**
 * Whether the error says the node did not take the transaction: the busy API,
 * or the 4xx answer as ordpool-sdk's `broadcastVia` words it. Every other error
 * (no answer, a 5xx, an answer that broke off) leaves it open.
 */
function isClearRefusal(err: unknown): boolean {
  return (
    err instanceof BroadcastNotSentError ||
    (err instanceof Error && /^broadcast HTTP 4\d\d: /u.test(err.message))
  );
}

/**
 * `send`, with the coins of its transaction noted while it runs: `hold` before
 * the request leaves, so a worker or page that stops meanwhile leaves the note
 * behind, and `settle` after the answer. Only a clear refusal settles as
 * `refused`. The answer or error of `send` passes as it is, after `settle`.
 * Bytes that are no transaction throw before anything is noted or sent.
 */
export function tellingSpends<T>(
  send: (rawHex: string) => Promise<T>,
  { hold, settle }: SpendNotes
): (rawHex: string) => Promise<T> {
  return async rawHex => {
    const attempt = { id: crypto.randomUUID(), outpoints: outpointsSpentBy(rawHex) };
    await hold(attempt);
    let sent: T;
    try {
      sent = await send(rawHex);
    } catch (err) {
      await settle(attempt, isClearRefusal(err) ? 'refused' : 'unclear');
      throw err;
    }
    await settle(attempt, 'sent');
    return sent;
  };
}
