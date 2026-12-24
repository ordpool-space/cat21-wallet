import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';

const title = 'The transaction may have been sent';
const checkFirst = 'Check your activity before you try again.';

/** What a person reads when a transaction may be out: never that it failed. */
export const outcomeUnknownText = {
  title,
  /** Below the title, where another try makes a second transaction with other coins. */
  body: `${checkFirst} If you send again now, you could pay twice.`,
  /** The one line of a dialog or a toast. */
  line: `${title}. ${checkFirst}`,
};

export function isOutcomeUnknown(error: unknown): boolean {
  return error instanceof BroadcastOutcomeUnknownError;
}

/**
 * What the page after a send is opened with. The browser keeps this over a reload,
 * but not the type of the error, so an unknown outcome is named beside it.
 */
export function errorPageState(error: unknown) {
  return { error, ...(isOutcomeUnknown(error) ? { isOutcomeUnknown: true } : {}) };
}

/** What the page after a request of a site is opened with when its transaction was not sent. */
export function requestErrorState(error: unknown, message: string) {
  return isOutcomeUnknown(error)
    ? { title: outcomeUnknownText.title, message: outcomeUnknownText.body, isOutcomeUnknown: true }
    : { title: 'Failed to broadcast', message };
}
