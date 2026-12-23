import { serverRefusedLogPrefix } from '@shared/server-guard';

/** What the person reads when an ask may be listed although no answer came. */
export const askWithoutAnswer =
  'Your ask may have reached the orderbook, but no answer came back. Check the orderbook before you try again.';

/**
 * Whether an ask or a bid may have reached the orderbook although no answer of
 * the orderbook itself came back: the request ended without one
 * (`network-error`), it took a server too long (`http-408`) or a server on the way
 * failed (`http-5xx`). A request the
 * wallet refused itself never left. `error` is the failure as text, the code
 * of the orderbook client with its detail.
 */
export function mayHaveReachedOrderbook(error: string): boolean {
  if (error.includes(serverRefusedLogPrefix) || error.includes('no orderbook server for'))
    return false;
  return /network-error|http-(?:408|5\d\d)/u.test(error);
}
