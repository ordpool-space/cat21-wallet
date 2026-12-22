import type { RequestEnd } from '@shared/messaging/answer-on-window-close';

/** What the dialog says of a request that takes no approval any more. */
export const requestEndCopy: Record<RequestEnd, string> = {
  answered: 'This request was already answered. Close this window and start again on the site.',
  approved:
    'This request was already approved. Close this window, and the site hears how it ended.',
};

/** The request ended before this approval: nothing is signed, and the site hears nothing new. */
export class RequestEndedError extends Error {
  override name = 'RequestEndedError';

  constructor(end: RequestEnd) {
    super(requestEndCopy[end]);
  }
}
