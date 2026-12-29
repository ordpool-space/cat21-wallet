import { type QueryKey, hashKey, useQueryClient } from '@tanstack/react-query';

/**
 * Why each query failed last. It hangs on React Query's own entry for the query, so it is that of
 * one account on one network, and goes with the entry when the wallet is removed or replaced.
 */
const lastFailures = new WeakMap<object, Error>();

/** Why the query of `queryKey` failed last, on any screen (see `useKeptFailures`). */
export function useLastFailure(queryKey: QueryKey, error: Error | null): Error | null {
  const query = useQueryClient().getQueryCache().get(hashKey(queryKey));
  if (!query) return null;
  if (error) lastFailures.set(query, error);
  return lastFailures.get(query) ?? null;
}
