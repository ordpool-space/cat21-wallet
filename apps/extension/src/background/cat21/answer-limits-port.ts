/**
 * Answers the pages' questions about the spending limits (`Cat21LimitsRequest`) with
 * what the service worker read from storage. Only our own extension pages are
 * answered (`isOwnPage`); a request of another shape and a failure underneath are
 * answered as such, so the asking page never waits on a silent port.
 */
import { asCat21LimitsRequest } from '@shared/cat21-limits-messages';
import { logger } from '@shared/logger';

import type { AgentLimitsStore } from './agent-limits';

interface LimitsWires {
  /** Whether the sender is one of our own extension pages (`isOwnExtensionPageSender`). */
  isOwnPage(sender: unknown): boolean;
  limits: Pick<AgentLimitsStore, 'read' | 'save' | 'turnOff' | 'checked'>;
}

/** The parts of a `chrome.runtime.Port` the service worker answers on. */
interface LimitsPortLike {
  sender?: unknown;
  postMessage(message: unknown): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
}

async function answerTo(message: unknown, sender: unknown, wires: LimitsWires): Promise<unknown> {
  if (!wires.isOwnPage(sender)) return { refused: 'sender-refused' };
  const request = asCat21LimitsRequest(message);
  if (!request) return { refused: 'invalid-request' };
  if (request.kind === 'read') return wires.limits.read();
  if (request.kind === 'checked') {
    await wires.limits.checked(request.accountId);
    return { outcome: 'stored' };
  }
  if (request.kind === 'turn-off') return wires.limits.turnOff(request.accountId);
  return wires.limits.save(request.accountId, request.limits, request.openedWith);
}

export function answerCat21LimitsPort(port: LimitsPortLike, wires: LimitsWires): void {
  function answer(reply: unknown) {
    try {
      port.postMessage(reply);
    } catch {
      // The page is gone; nobody waits for the answer.
    }
  }
  port.onMessage.addListener(message => {
    void answerTo(message, port.sender, wires).then(answer, (error: unknown) => {
      logger.error('The spending limits', error);
      answer({ refused: 'limits-failed' });
    });
  });
}
