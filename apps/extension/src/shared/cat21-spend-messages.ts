import type { CoinAddresses } from './cat21/coin-addresses';
import { type SpendOutcome, isOutpoint } from './cat21/spent-outpoints';

/**
 * The popup's questions to the service worker's spend ledger, the one
 * counter of the daily limits for manual and autonomous actions (HARD RULE
 * #12): the account's spend booked today, and booking what a manual signature
 * is about to spend, before the popup signs. The same port takes its word on
 * which coins a transaction spends, before it is sent and once its answer is in
 * (`coins-spent`), and says whether one spent a coin (`coin-state`); neither books
 * anything. They go over their own port
 * (`CAT21_SPEND_PORT`), one question per connection the popup opens, so only
 * the service worker answers: every open extension page answers a broadcast runtime
 * message. The service worker answers only its own extension pages
 * (`answerCat21SpendRequest`).
 */
export const CAT21_SPEND_PORT = 'cat21-spend';
export type Cat21SpendRequest =
  | { source: 'cat21-spend'; kind: 'spent-today'; accountId: string }
  /**
   * A transaction of the page is about to go out (`unclear`), or its answer is
   * in: the agent keeps off its coins unless it was refused.
   */
  | {
      source: 'cat21-spend';
      kind: 'coins-spent';
      /** `SpendAttempt.id`. */
      attemptId: string;
      outcome: SpendOutcome | 'refused';
      outpoints: string[];
    }
  /**
   * Whether a broadcast of this wallet spent `outpoint`, or may have: noted, or
   * since the page began to read (`since`, milliseconds since the epoch). Refused
   * with the coin's reason (`SpentCoinRefusal`) when one did.
   */
  | { source: 'cat21-spend'; kind: 'coin-state'; outpoint: string; since: number }
  | {
      source: 'cat21-spend';
      kind: 'book-manual';
      accountId: string;
      /** The PSBT the popup is about to sign, hex. */
      psbtHex: string;
      inputIndexes: 'all' | number[];
      /** Where the popup's coin scan found each coin; one missing here is not signed for. */
      coinAddresses: CoinAddresses;
      /** The popup's account, as it derives it for its own signature. */
      account: { paymentAddress: string; ordinalsAddress: string; ordinalsPublicKey: string };
    };

export type Cat21SpendReply = { ok: true; sats: number } | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isCat21SpendRequest(message: unknown): message is Cat21SpendRequest {
  if (!isRecord(message) || message.source !== 'cat21-spend') return false;
  if (message.kind === 'coins-spent') {
    return (
      typeof message.attemptId === 'string' &&
      message.attemptId.length > 0 &&
      (message.outcome === 'sent' ||
        message.outcome === 'unclear' ||
        message.outcome === 'refused') &&
      Array.isArray(message.outpoints) &&
      message.outpoints.length > 0 &&
      message.outpoints.every(isOutpoint)
    );
  }
  if (message.kind === 'coin-state') {
    return isOutpoint(message.outpoint) && Number.isSafeInteger(message.since);
  }
  if (typeof message.accountId !== 'string') return false;
  if (message.kind === 'spent-today') return true;
  const account = message.account;
  return (
    message.kind === 'book-manual' &&
    typeof message.psbtHex === 'string' &&
    isRecord(message.coinAddresses) &&
    Object.values(message.coinAddresses).every(address => typeof address === 'string') &&
    isRecord(account) &&
    typeof account.paymentAddress === 'string' &&
    typeof account.ordinalsAddress === 'string' &&
    typeof account.ordinalsPublicKey === 'string' &&
    (message.inputIndexes === 'all' ||
      (Array.isArray(message.inputIndexes) &&
        message.inputIndexes.every(i => typeof i === 'number')))
  );
}

function isCat21SpendReply(value: unknown): value is Cat21SpendReply {
  if (!isRecord(value)) return false;
  return value.ok === true ? typeof value.sats === 'number' : typeof value.reason === 'string';
}

/**
 * Sends `request` to the service worker and answers its reply; a missing or
 * malformed reply is a refusal, never a zero.
 */
export async function askCat21Spend(
  sendMessage: (message: Cat21SpendRequest) => Promise<unknown>,
  request: Cat21SpendRequest
): Promise<Cat21SpendReply> {
  const reply = await sendMessage(request);
  return isCat21SpendReply(reply) ? reply : { ok: false, reason: 'no-answer' };
}

/** A manual signature's spend that was not booked, or not surely. */
export class SpendRefusedError extends Error {
  /** Whether the spend may be booked all the same: the ledger could not tell, or no answer came. */
  public readonly isBookingUnclear: boolean;

  constructor(reason: string) {
    super(`spend-refused: ${reason}`);
    this.name = 'SpendRefusedError';
    this.isBookingUnclear = reason === 'booking-unclear' || reason === 'no-answer';
  }
}

/**
 * Books a manual signature's spend through the service worker before the popup
 * signs, and answers the booked sats; a refusal or a missing or malformed
 * answer throws (`SpendRefusedError`), so the signature never runs unbooked.
 */
export async function bookOrRefuse(
  sendMessage: (message: Cat21SpendRequest) => Promise<unknown>,
  request: Extract<Cat21SpendRequest, { kind: 'book-manual' }>
): Promise<number> {
  const reply = await askCat21Spend(sendMessage, request);
  if (!reply.ok) throw new SpendRefusedError(reply.reason);
  return reply.sats;
}

/** The parts of a `chrome.runtime.Port` one question needs. */
interface SpendPortLike {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

/**
 * Asks one question over a fresh `CAT21_SPEND_PORT` connection and answers
 * the first reply, or `undefined` when the port closes without one (which
 * `askCat21Spend` reads as a refusal).
 */
export function askOverCat21SpendPort(
  connect: (info: { name: string }) => SpendPortLike,
  message: Cat21SpendRequest
): Promise<unknown> {
  return new Promise(resolve => {
    const port = connect({ name: CAT21_SPEND_PORT });
    port.onMessage.addListener(reply => {
      resolve(reply);
      port.disconnect();
    });
    port.onDisconnect.addListener(() => resolve(undefined));
    port.postMessage(message);
  });
}
