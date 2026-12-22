import { askCat21Spend, askOverCat21SpendPort } from '@shared/cat21-spend-messages';
import type { SpendOutcome } from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';

/**
 * Tells the service worker which coins a transaction of this page spent, once
 * it went out or may have, so the agent does not spend them again. Nobody
 * waits for it: the broadcast stands whether or not the worker answers.
 */
export function tellCoinsSpent(outpoints: string[], outcome: SpendOutcome): void {
  askCat21Spend(message => askOverCat21SpendPort(info => chrome.runtime.connect(info), message), {
    source: 'cat21-spend',
    kind: 'coins-spent',
    outcome,
    outpoints,
  }).then(
    reply => {
      if (!reply.ok) logger.error(`The agent was not told of spent coins: ${reply.reason}`);
    },
    (err: unknown) => logger.error('The agent was not told of spent coins', err)
  );
}
