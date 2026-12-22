import { askCat21Spend, askOverCat21SpendPort } from '@shared/cat21-spend-messages';
import { logger } from '@shared/logger';

/**
 * Tells the service worker that a transaction of this page went out, or may
 * have, so the agent's next coin read asks the network. Nobody waits for it:
 * the broadcast stands whether or not the worker answers.
 */
export function tellCoinsSpent(): void {
  askCat21Spend(message => askOverCat21SpendPort(info => chrome.runtime.connect(info), message), {
    source: 'cat21-spend',
    kind: 'coins-spent',
  }).then(
    reply => {
      if (!reply.ok) logger.error(`The agent's coin read was not dropped: ${reply.reason}`);
    },
    (err: unknown) => logger.error("The agent's coin read was not dropped", err)
  );
}
