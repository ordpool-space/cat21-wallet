import {
  type Cat21SpendReply,
  askCat21Spend,
  askOverCat21SpendPort,
} from '@shared/cat21-spend-messages';
import type { SpendAttempt, SpendOutcome } from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';

/** How long a person's transaction waits for the service worker to note its coins. */
const NOTE_WAIT_MS = 3_000;

function reportUntold(reason: unknown): void {
  logger.error('The agent was not told of spent coins', reason);
}

/** Has the service worker note the attempt; a failure is logged and goes no further. */
async function tell(
  { id, outpoints }: SpendAttempt,
  outcome: SpendOutcome | 'refused'
): Promise<void> {
  try {
    const reply: Cat21SpendReply = await askCat21Spend(
      message => askOverCat21SpendPort(info => chrome.runtime.connect(info), message),
      { source: 'cat21-spend', kind: 'coins-spent', attemptId: id, outcome, outpoints }
    );
    if (!reply.ok) reportUntold(reply.reason);
  } catch (err) {
    reportUntold(err);
  }
}

/**
 * Tells the service worker which coins a transaction of this page spends, so
 * the agent keeps off them: before it is sent, and what became of it. Only the
 * agent is held to the notes. A person decides over their own coins, so the
 * transaction goes out also when the note was not taken, or not in time.
 */
export const pageSpendNotes = {
  async hold(attempt: SpendAttempt): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>(resolve => {
      timer = setTimeout(() => {
        reportUntold('no answer in time');
        resolve();
      }, NOTE_WAIT_MS);
    });
    await Promise.race([tell(attempt, 'unclear'), waited]);
    clearTimeout(timer);
  },
  settle(attempt: SpendAttempt, outcome: SpendOutcome | 'refused'): void {
    void tell(attempt, outcome);
  },
};
