import { type AgentLimitsStore, createAgentLimits } from '@background/cat21/agent-limits';
import { answerCat21LimitsPort } from '@background/cat21/answer-limits-port';
import { createOneAtATime } from '@background/cat21/one-at-a-time';
import { accountsWithSpend } from '@background/cat21/spend-ledger';

import type { browserStorage } from './browser-storage';

/** The service worker's reader and writer of the limits, over the storage of a browser. */
export function limitsOf({
  chromeStorage: { local, session },
}: ReturnType<typeof browserStorage>): AgentLimitsStore {
  return createAgentLimits({
    local,
    session,
    oneAtATime: createOneAtATime(),
    accountsWithSpend: () => accountsWithSpend(local),
  });
}

/** `chrome.runtime.connect` of a page: the service worker answers it with `limits`. */
export function connectToLimits(limits: AgentLimitsStore) {
  const toPage: ((message: unknown) => void)[] = [];
  const toWorker: ((message: unknown) => void)[] = [];
  answerCat21LimitsPort(
    {
      postMessage: message => toPage.forEach(hear => hear(structuredClone(message))),
      onMessage: { addListener: hear => void toWorker.push(hear) },
    },
    { isOwnPage: () => true, limits }
  );
  return {
    postMessage: (message: unknown) => toWorker.forEach(hear => hear(structuredClone(message))),
    disconnect: () => undefined,
    onMessage: { addListener: (hear: (message: unknown) => void) => void toPage.push(hear) },
    onDisconnect: { addListener: () => undefined },
  };
}
