import type { NetworkConfiguration } from '@leather.io/models';

import {
  type SendReply,
  type SendRequest,
  type ShownWallet,
  isSendRequest,
} from '@shared/cat21/send-messages';
import type { NoteOptions, SendAnswer, SendOrder } from '@shared/cat21/send-order';
import { fixedNetworkIdOf } from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';

import type { createOwnSends } from './own-sends';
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
  ownSends: Pick<
    ReturnType<typeof createOwnSends>,
    'close' | 'hasTrace' | 'linesOf' | 'orderToSendAgain' | 'outcomesOf' | 'triesTo'
  >;
  /** The network configuration the wallet has stored under this id; undefined for none. */
  networkOf(networkId: string): Promise<NetworkConfiguration | undefined>;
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
  { sendTransaction, noteTransaction, coins, sent, ownSends, networkOf }: SendPortWires
): Promise<SendReply> {
  async function ownerOf({ accountId, networkId }: ShownWallet) {
    const network = await networkOf(networkId);
    if (!network) throw new Error('the wallet does not know this network');
    return { accountId, network: fixedNetworkIdOf(network) };
  }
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
    case 'open-sends':
      return {
        kind: 'open-sends',
        lines: await ownSends.linesOf(await ownerOf(request.wallet)),
      };
    case 'send-again': {
      const order = await ownSends.orderToSendAgain(await ownerOf(request.wallet), request.txid);
      // It may have been sent before, so its absence is no "not sent".
      const answer: SendAnswer = order
        ? await answerOf(sendTransaction(order))
        : {
            result: 'unknown',
            detail: 'the signed transaction is not there any more',
            turnedDown: null,
          };
      return { kind: 'send', answer };
    }
    case 'close-line':
      await ownSends.close(await ownerOf(request.wallet), request.txid);
      return { kind: 'close-line' };
    case 'tries-to':
      return {
        kind: 'tries-to',
        tries: await ownSends.triesTo(await ownerOf(request.wallet), request.script),
      };
    case 'outcomes':
      return { kind: 'outcomes', outcomes: await ownSends.outcomesOf(request.txids) };
    case 'trace': {
      const owner = await ownerOf(request.wallet);
      return {
        kind: 'trace',
        hasTrace: await ownSends.hasTrace(owner, request.txid, request.script),
      };
    }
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
