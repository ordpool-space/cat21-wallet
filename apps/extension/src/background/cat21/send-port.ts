import { type SendReply, type SendRequest, isSendRequest } from '@shared/cat21/send-messages';
import type { NoteOptions, SendOrder } from '@shared/cat21/send-order';
import { logger } from '@shared/logger';

import { answerOf, refusalOf } from './send-transaction';
import type { createSentTransactions } from './sent-transactions';
import type { createSpentCoins } from './spent-coins';

interface SendPortWires {
  /** Whether the sender is one of our own extension pages (`isOwnExtensionPageSender`). */
  isOwnPage(sender: unknown): boolean;
  sendTransaction(order: SendOrder): Promise<string>;
  noteTransaction(order: SendOrder, outpoints: string[], options: NoteOptions): Promise<void>;
  coins: Pick<ReturnType<typeof createSpentCoins>, 'touchedAmong' | 'standingOf'>;
  sent: Pick<ReturnType<typeof createSentTransactions>, 'bytesOf'>;
}

/** The parts of a `chrome.runtime.Port` the service worker answers on. */
interface AnsweredPort {
  sender?: unknown;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
}

async function replyTo(
  request: SendRequest,
  { sendTransaction, noteTransaction, coins, sent }: SendPortWires
): Promise<SendReply> {
  switch (request.kind) {
    case 'send':
      return { kind: 'send', answer: await answerOf(sendTransaction(request.order)) };
    case 'note':
      return {
        kind: 'note',
        refusal: await refusalOf(
          noteTransaction(request.order, request.outpoints, {
            mayShareUnclear: request.mayShareUnclear,
          })
        ),
      };
    case 'standing': {
      const { outpoints, txid, networkId } = request;
      return { kind: 'standing', ...(await coins.standingOf({ outpoints, txid, networkId })) };
    }
    case 'touched': {
      const { held, freed } = await coins.touchedAmong(request.outpoints);
      return { kind: 'touched', held: [...held], freed: [...freed] };
    }
    case 'sent-bytes':
      return { kind: 'sent-bytes', rawTx: await sent.bytesOf(request.networkId, request.txid) };
    default: {
      const exhaustive: never = request;
      return exhaustive;
    }
  }
}

/**
 * Answers the send questions of our own pages. Any other sender and a question
 * of another shape are cut off before anything is read or sent. A window that
 * closed meanwhile gets no answer; what it asked for goes on.
 */
export function answerSendPort(port: AnsweredPort, wires: SendPortWires): void {
  port.onMessage.addListener(message => {
    if (!wires.isOwnPage(port.sender) || !isSendRequest(message)) {
      port.disconnect();
      return;
    }
    replyTo(message, wires).then(
      reply => {
        try {
          port.postMessage(reply);
        } catch {
          // The window is gone; nobody waits for the answer.
        }
      },
      (err: unknown) => {
        logger.error('A question about sending got no answer', err);
        port.disconnect();
      }
    );
  });
}
