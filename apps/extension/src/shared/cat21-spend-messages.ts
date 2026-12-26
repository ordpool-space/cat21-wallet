import { type OpensAt, isOpensAt } from './cat21/damaged-spend-record';

/**
 * The popup's three questions to the service worker's spend ledger, the one
 * counter of the daily limits for manual and autonomous actions (HARD RULE
 * #12): the account's spend booked today, and booking what a manual signature
 * is about to spend, before the popup signs; and whether the wallet is still on the
 * account and network a window shows, before it publishes an ask. They go over their own port
 * (`CAT21_SPEND_PORT`), one question per connection the popup opens, so only
 * the service worker answers: every open extension page answers a broadcast runtime
 * message. The service worker answers only its own extension pages
 * (`answerCat21SpendRequest`).
 */
export const CAT21_SPEND_PORT = 'cat21-spend';
export type Cat21SpendRequest =
  | { source: 'cat21-spend'; kind: 'spent-today'; accountId: string }
  | { source: 'cat21-spend'; kind: 'in-use'; accountId: string; networkId: string }
  | {
      source: 'cat21-spend';
      kind: 'book-manual';
      accountId: string;
      /** The id of the network configuration the window shows. */
      networkId: string;
      /** The PSBT the popup is about to sign, hex. */
      psbtHex: string;
      inputIndexes: 'all' | number[];
      /** The popup's account, as it derives it for its own signature. */
      account: { paymentAddress: string; ordinalsAddress: string; ordinalsPublicKey: string };
      /**
       * The kept request the window was opened for, null for one the person opened in the
       * wallet. The service worker reads from it who asked.
       */
      requestId: string | null;
      /** The person ticked that the daily limit is not checked, while the ledger is damaged. */
      isTicked: boolean;
    };

export type Cat21SpendReply =
  | { ok: true; sats: number }
  /** `opensAt`: for a damaged ledger, when a new one begins. */
  | { ok: false; reason: string; opensAt?: OpensAt };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isCat21SpendRequest(message: unknown): message is Cat21SpendRequest {
  if (!isRecord(message) || message.source !== 'cat21-spend') return false;
  if (typeof message.accountId !== 'string') return false;
  if (message.kind === 'spent-today') return true;
  if (typeof message.networkId !== 'string') return false;
  if (message.kind === 'in-use') return true;
  const account = message.account;
  return (
    message.kind === 'book-manual' &&
    typeof message.psbtHex === 'string' &&
    (message.requestId === null || typeof message.requestId === 'string') &&
    typeof message.isTicked === 'boolean' &&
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
  if (value.ok === true) return typeof value.sats === 'number';
  return (
    typeof value.reason === 'string' && (value.opensAt === undefined || isOpensAt(value.opensAt))
  );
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

/** The end of a lock in the text of a refusal, read again by the window's error copy. */
function opensText(opensAt: OpensAt | undefined): string {
  if (typeof opensAt === 'number') return `, opens at ${opensAt}`;
  return opensAt ? `, opens at least at ${opensAt.atLeast}` : '';
}

/**
 * Books a manual signature's spend through the service worker before the popup
 * signs; a refusal or a missing or malformed answer throws, so the signature
 * never runs unbooked.
 */
export async function bookOrRefuse(
  sendMessage: (message: Cat21SpendRequest) => Promise<unknown>,
  request: Extract<Cat21SpendRequest, { kind: 'book-manual' }>
): Promise<void> {
  const reply = await askCat21Spend(sendMessage, request);
  if (reply.ok) return;
  throw new Error(`spend-refused: ${reply.reason}${opensText(reply.opensAt)}`);
}

/** Throws unless the wallet is still on the account and network of `request`. */
export async function askIfInUse(
  sendMessage: (message: Cat21SpendRequest) => Promise<unknown>,
  request: Extract<Cat21SpendRequest, { kind: 'in-use' }>
): Promise<void> {
  const reply = await askCat21Spend(sendMessage, request);
  if (!reply.ok) throw new Error(`wallet-not-in-use: ${reply.reason}`);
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
