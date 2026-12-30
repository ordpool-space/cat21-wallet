import { onlineManager } from '@tanstack/react-query';

interface FirstRead {
  isLoading: boolean;
  /** No answer and no failure. */
  isPending: boolean;
  isEnabled: boolean;
  fetchStatus: 'fetching' | 'paused' | 'idle';
}

/**
 * HACK -- Cat21: whether the first read of a query runs, which `isLoading` alone does not tell.
 * React Query calls a query idle, with no answer and no failure, once the screen that began its
 * read is left: that read is given up, and it says so of the query even when the next screen has
 * begun one. A read that waits for the network, and a query that is turned off, do not run. Of a
 * query called idle only the connection itself tells whether its read waits.
 */
export function isFirstReadRunning(read: FirstRead): boolean {
  if (read.isLoading) return true;
  const mayRun = read.fetchStatus !== 'paused' && onlineManager.isOnline();
  return read.isPending && read.isEnabled && mayRun;
}

export function toFetchState<T>({
  data,
  isLoading,
  isError,
  error,
}: {
  data?: T;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
}) {
  if (isLoading) {
    return { state: 'loading' } as const;
  }
  if (isError) {
    return {
      state: 'error',
      errorMessage: error?.message ?? '',
    } as const;
  }
  if (!data) {
    return {
      state: 'error',
      errorMessage: '',
    } as const;
  }
  return {
    state: 'success',
    value: data,
  } as const;
}
