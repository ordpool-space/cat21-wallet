import { useRef } from 'react';

interface Read {
  data?: unknown;
  isError: boolean;
  error: Error | null;
  /** How often this read has failed. */
  errorUpdateCount: number;
}

/**
 * The failure of a read, `lastFailure` being why it failed last, or null for one that has an
 * answer or runs for the first time.
 */
export function keptFailure(read: Read, lastFailure: Error | null): Error | null {
  const runsAgain = read.data === undefined && read.errorUpdateCount > 0;
  if (!read.isError && !runsAgain) return null;
  return lastFailure ?? new Error('');
}

/**
 * React Query forgets the failure of a read without an answer as soon as it runs
 * again, and calls it a first load. This keeps the failure until there is an
 * answer, so a screen goes on saying why it waits. `failureOf` gives the read's
 * failure, or null for one that has an answer or runs for the first time.
 */
export function useKeptFailures() {
  const failures = useRef(new Map<string, Error>());
  return function failureOf(key: string, read: Read): Error | null {
    if (read.isError && read.error) failures.current.set(key, read.error);
    return keptFailure(read, failures.current.get(key) ?? null);
  };
}
