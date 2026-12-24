import { isError } from '@leather.io/utils';

/** The fee is known by now, and the person has not seen it: the site did nothing wrong. */
export class FeeKnownError extends Error {
  override name = 'FeeKnownError';
}

/** What the error page says of a request that was not signed. */
export function failedToSign(error: unknown) {
  return {
    message: isError(error) ? error.message : '',
    title: 'Failed to sign',
    ...(error instanceof FeeKnownError ? { isToReport: false } : {}),
  };
}
