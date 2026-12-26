import type { RequestEnd } from '@shared/messaging/answer-on-window-close';

/** What the dialog says of a request that takes no approval any more. */
export const requestEndCopy: Record<RequestEnd, string> = {
  answered: 'This request was already answered. Close this window and start again on the site.',
  approved:
    'This request was already approved. Close this window, and the site hears how it ended.',
  elsewhere: 'This request is open in another window. Continue there.',
  gone: 'This request is no longer open. Start again on the site.',
};

/** The request takes no approval or answer any more: nothing is signed or sent for it. */
export class RequestEndedError extends Error {
  override name = 'RequestEndedError';

  constructor(end: RequestEnd) {
    super(requestEndCopy[end]);
  }
}
