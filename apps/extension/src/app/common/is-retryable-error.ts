import { HttpStatusCode, isAxiosError } from 'axios';

/** A failed read that may work a moment later: no answer, or a server that is in trouble or busy. */
export function isRetryableError(error: unknown): boolean {
  if (!isAxiosError(error)) return false;
  if (!error.response) return true;
  const status = error.response.status;

  return (
    status >= 500 ||
    status === HttpStatusCode.RequestTimeout ||
    status === HttpStatusCode.TooManyRequests
  );
}
