import { BitcoinError } from '@leather.io/bitcoin';

import { isRetryableError } from '@app/common/is-retryable-error';

/** Why a send request has no transaction, as its window says it. */
interface BuildFailure {
  /** The window builds it again by itself; a lasting cause needs another request. */
  isPassing: boolean;
  text: string;
}

export function buildFailureOf(error: unknown): BuildFailure {
  if (isRetryableError(error))
    return {
      isPassing: true,
      text: 'The fee could not be worked out just now, because a server did not answer. This window tries again by itself, so you can leave it open.',
    };
  if (error instanceof BitcoinError && error.message === 'InvalidAddress')
    return {
      isPassing: false,
      text: 'This request names an address bitcoin cannot be sent to, so it cannot be approved. Cancel it, and start it again from the site with another address.',
    };
  const cause = error instanceof Error ? error.message : String(error);
  return {
    isPassing: false,
    text: `The transaction of this request could not be built (${cause}), so it cannot be approved. Cancel it, and change the request on the site.`,
  };
}
