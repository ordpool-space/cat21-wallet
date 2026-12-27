import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';

import { isTurnedDown, outcomeOfFailure } from './after-broadcast';
import { SendRefusedError } from './send-refusals';

const title = 'The transaction may have been sent';
const checkFirst = 'Check your activity before you try again.';

/** What a person reads when a transaction may be out: never that it failed. */
export const outcomeUnknownText = {
  title,
  /** Below the title, where another try makes a second transaction with other coins. */
  body: `${checkFirst} If you send again now, you could pay twice.`,
  /** The one line of a dialog or a toast. */
  line: `${title}. ${checkFirst}`,
  /** Below the body, where the activity may be the one of another account. */
  elsewhere:
    'The wallet may be on another account or network now. Go back to the one you sent from before you check.',
};

/** Told behind the code, and to an agent, when nobody knows whether the orderbook took the ask. */
export const ASK_IS_OPEN =
  'The orderbook did not confirm the ask, so it may or may not be published.';

export function isOutcomeUnknown(error: unknown): boolean {
  return error instanceof BroadcastOutcomeUnknownError;
}

/**
 * What the page after a send is opened with. The browser keeps this over a reload,
 * but not the type of the error, so an unknown outcome is named beside it, with the
 * wallet, account and network of the send (`shownWallet`).
 */
export function errorPageState(error: unknown, of: string) {
  return { error, ...(isOutcomeUnknown(error) ? { isOutcomeUnknown: true, of } : {}) };
}

/** What the page after a request of a site is opened with when its transaction was not sent. */
export function requestErrorState(error: unknown, message: string, of: string) {
  return isOutcomeUnknown(error)
    ? {
        title: outcomeUnknownText.title,
        message: outcomeUnknownText.body,
        isOutcomeUnknown: true,
        of,
      }
    : { title: 'Failed to broadcast', message };
}

/** What a person reads of a send whose own page is gone by the time it is over. */
export const resultText = {
  sent: 'The transaction was sent.',
  failed: 'The transaction was not sent.',
  unknown: outcomeUnknownText.line,
};

export interface SendResult {
  result: keyof typeof resultText;
  /** The wallet, account and network it was sent from (`shownWallet`). */
  of: string;
  txid?: string;
}

/**
 * The result of a send that ended with an error. It failed only when surely nobody took the
 * transaction: the wallet did not send it, or the node turned it down for itself.
 */
export function resultOfError(error: unknown): SendResult['result'] {
  if (error instanceof SendRefusedError || isTurnedDown(error)) return 'failed';
  return outcomeOfFailure(error) === 'sent' ? 'sent' : 'unknown';
}

/** What a page is opened with that tells such a result: no amount and no recipient. */
export function lateState({ result, of, txid }: SendResult) {
  const told = { of, ...(txid && result !== 'failed' ? { txid } : {}) };
  return result === 'unknown' ? { isOutcomeUnknown: true, ...told } : { late: result, ...told };
}
