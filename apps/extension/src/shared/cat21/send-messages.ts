/**
 * What a window asks the service worker about sending: to send a finished
 * transaction, to note one somebody else may finish and send, which coins of a list this wallet's transactions
 * touched, whether a site may have coins signed, and the bytes of a transaction it sent. One
 * question per connection over a port of its own, so only the service worker
 * answers, and it answers only our own extension pages (`answerSendPort`).
 *
 * The window names the transaction, and the account, the unlock and the network it
 * was signed for, and which coins of a transaction to note this wallet signed for. All
 * other coins, the txid and the server are the service worker's to read.
 */
import { BroadcastNotSentError, BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';

import type { NoteOptions, SendAnswer, SendOrder } from './send-order';
import { SEND_REFUSALS, type SendRefusal, SendRefusedError } from './send-refusals';
import {
  COIN_STANDINGS,
  type HeldAs,
  type StandingAnswer,
  type StandingQuestion,
  isHeldAs,
  isOutpoint,
  isTxid,
} from './spent-outpoints';

export const SEND_PORT = 'cat21-send';

export type SendRequest =
  | { kind: 'send'; order: SendOrder }
  | ({ kind: 'note'; order: SendOrder; outpoints: string[] } & NoteOptions)
  | ({ kind: 'standing' } & StandingQuestion)
  | { kind: 'touched'; outpoints: string[] }
  | { kind: 'sent-bytes'; networkId: string; txid: string };

export type SendReply =
  | { kind: 'send'; answer: SendAnswer }
  | { kind: 'note'; refusal: SendRefusal | null }
  | ({ kind: 'standing' } & StandingAnswer)
  | { kind: 'touched'; held: [string, HeldAs][]; freed: string[] }
  | { kind: 'sent-bytes'; rawTx: string | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOutpoints(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isOutpoint);
}

function isOrder(value: unknown): value is SendOrder {
  return (
    isRecord(value) &&
    typeof value.rawTx === 'string' &&
    typeof value.accountId === 'string' &&
    typeof value.isAccountNamedByRequest === 'boolean' &&
    (value.unlockId === null || typeof value.unlockId === 'string') &&
    (value.walletId === null || typeof value.walletId === 'string') &&
    typeof value.networkId === 'string' &&
    typeof value.isNetworkNamedBySite === 'boolean' &&
    (value.replacedTxid === null || isTxid(value.replacedTxid))
  );
}

export function isSendRequest(message: unknown): message is SendRequest {
  if (!isRecord(message)) return false;
  switch (message.kind) {
    case 'touched':
      return isOutpoints(message.outpoints);
    case 'standing':
      return (
        isOutpoints(message.outpoints) &&
        (message.txid === null || isTxid(message.txid)) &&
        typeof message.networkId === 'string'
      );
    case 'sent-bytes':
      return typeof message.networkId === 'string' && isTxid(message.txid);
    case 'send':
      return isOrder(message.order);
    case 'note':
      return (
        isOrder(message.order) &&
        isOutpoints(message.outpoints) &&
        typeof message.mayShareUnclear === 'boolean'
      );
    default:
      return false;
  }
}

function isSendRefusal(value: unknown): value is SendRefusal {
  return SEND_REFUSALS.some(reason => reason === value);
}

function isAnswer(value: unknown): value is SendAnswer {
  if (!isRecord(value)) return false;
  switch (value.result) {
    case 'sent':
      return isTxid(value.txid);
    case 'refused':
      return isSendRefusal(value.reason);
    case 'busy':
      return value.retryAfterSeconds === null || Number.isSafeInteger(value.retryAfterSeconds);
    case 'turned-down':
      return typeof value.message === 'string';
    case 'unknown':
      return typeof value.detail === 'string';
    default:
      return false;
  }
}

function isHeldEntry(value: unknown): value is [string, HeldAs] {
  return Array.isArray(value) && value.length === 2 && isOutpoint(value[0]) && isHeldAs(value[1]);
}

function isReply(value: unknown): value is SendReply {
  if (!isRecord(value)) return false;
  if (value.kind === 'send') return isAnswer(value.answer);
  if (value.kind === 'note') return value.refusal === null || isSendRefusal(value.refusal);
  if (value.kind === 'sent-bytes') return value.rawTx === null || typeof value.rawTx === 'string';
  if (value.kind === 'standing') {
    return COIN_STANDINGS.some(one => one === value.standing) && isOutpoints(value.unchecked);
  }
  return (
    value.kind === 'touched' &&
    isOutpoints(value.freed) &&
    Array.isArray(value.held) &&
    value.held.every(isHeldEntry)
  );
}

/** The parts of a `chrome.runtime.Port` one question needs. */
interface AskedPort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

const COINS_UNREADABLE =
  'The wallet could not check which coins are already spent. Try again in a moment.';

type Connect = (info: { name: string }) => AskedPort;

/**
 * Asks one question over a fresh connection; undefined without a well-formed answer.
 * Rejects with `ifNotAsked` when the browser does not hand the question over, as in a
 * page of a wallet that was reloaded meanwhile: nothing was done then. `ended` stops
 * the wait, not what was asked for.
 */
function ask(
  connect: Connect,
  request: SendRequest,
  ifNotAsked: SendRefusal,
  ended?: AbortSignal
): Promise<SendReply | undefined> {
  return new Promise((resolve, reject) => {
    try {
      const port = connect({ name: SEND_PORT });
      port.onMessage.addListener(reply => {
        resolve(isReply(reply) ? reply : undefined);
        port.disconnect();
      });
      port.onDisconnect.addListener(() => resolve(undefined));
      function stopWaiting() {
        resolve(undefined);
        port.disconnect();
      }
      if (ended?.aborted) return stopWaiting();
      ended?.addEventListener('abort', stopWaiting, { once: true });
      port.postMessage(request);
    } catch (cause) {
      reject(new SendRefusedError(ifNotAsked, { cause }));
    }
  });
}

/**
 * Has the service worker send a transaction, once, and answers its txid. Rejects
 * with a `SendRefusedError` or a `BroadcastNotSentError` when nothing was sent,
 * with the server's words when that turned it down, and with a
 * `BroadcastOutcomeUnknownError` when it may have been sent: also when the
 * connection ends without an answer, since the service worker may have sent it by then.
 */
export async function sendOverPort(connect: Connect, order: SendOrder): Promise<string> {
  const reply = await ask(connect, { kind: 'send', order }, 'locked');
  if (reply?.kind !== 'send') {
    throw new BroadcastOutcomeUnknownError('the wallet stopped before the answer was in');
  }
  const { answer } = reply;
  switch (answer.result) {
    case 'sent':
      return answer.txid;
    case 'refused':
      throw new SendRefusedError(answer.reason);
    case 'busy':
      throw new BroadcastNotSentError(answer.retryAfterSeconds);
    case 'turned-down':
      throw new Error(answer.message);
    case 'unknown':
      throw new BroadcastOutcomeUnknownError(answer.detail);
    default: {
      const exhaustive: never = answer;
      return exhaustive;
    }
  }
}

/**
 * The coins of a list this wallet's transactions touched; rejects when that cannot be known.
 * A window asks this to show coins, before anybody sends, so the error names no send.
 */
export async function askTouchedAmong(connect: Connect, outpoints: string[]) {
  function unreadable(cause?: unknown) {
    return new Error(COINS_UNREADABLE, { cause });
  }
  const reply = await ask(connect, { kind: 'touched', outpoints }, 'spent-coins-unreadable').catch(
    (cause: unknown) => {
      throw unreadable(cause);
    }
  );
  if (reply?.kind !== 'touched') throw unreadable();
  return { held: new Map(reply.held), freed: new Set(reply.freed) };
}

/**
 * Has the coins this wallet signed for noted before somebody else gets the transaction.
 * Rejects with a `SendRefusedError` when they are not, also without an answer: nobody may
 * get it then.
 */
export async function noteOverPort(
  connect: Connect,
  order: SendOrder,
  outpoints: string[],
  { mayShareUnclear }: NoteOptions
): Promise<void> {
  const reply = await ask(
    connect,
    { kind: 'note', order, outpoints, mayShareUnclear },
    'spent-coins-unreadable'
  );
  if (reply?.kind !== 'note') throw new SendRefusedError('spent-coins-unreadable');
  if (reply.refusal) throw new SendRefusedError(reply.refusal);
}

/**
 * Whether a site may have coins signed (`CoinStanding`); rejects when that cannot be known,
 * or not before `ended`.
 */
export async function askStandingOf(
  connect: Connect,
  question: StandingQuestion,
  ended?: AbortSignal
): Promise<StandingAnswer> {
  const reply = await ask(
    connect,
    { kind: 'standing', ...question },
    'spent-coins-unreadable',
    ended
  );
  if (reply?.kind !== 'standing') throw new SendRefusedError('spent-coins-unreadable');
  return { standing: reply.standing, unchecked: reply.unchecked };
}

/**
 * The bytes of a transaction this wallet sent on a network in this browser session; null
 * when it kept none. Rejects when that cannot be known.
 */
export async function askSentBytes(
  connect: Connect,
  networkId: string,
  txid: string
): Promise<string | null> {
  const reply = await ask(
    connect,
    { kind: 'sent-bytes', networkId, txid },
    'spent-coins-unreadable'
  );
  if (reply?.kind !== 'sent-bytes') throw new SendRefusedError('spent-coins-unreadable');
  return reply.rawTx;
}
