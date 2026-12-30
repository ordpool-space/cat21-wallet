// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';

import { useKeptFailures } from './use-kept-failures';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

it('keeps the failure of a read without an answer while it runs again, until it has one', async () => {
  let answer = Promise.withResolvers<string>();
  function readCoins() {
    return answer.promise;
  }
  const { result } = renderHook(
    () => {
      const query = useQuery({ queryKey: ['coins'], queryFn: readCoins });
      return { query, failure: useKeptFailures()('coins', query)?.message ?? null };
    },
    { wrapper }
  );
  expect(result.current.failure).toBeNull();
  act(() => answer.reject(new Error('HTTP 503')));
  await waitFor(() => expect(result.current.failure).toBe('HTTP 503'));

  answer = Promise.withResolvers<string>();
  act(() => void result.current.query.refetch());
  await waitFor(() => expect(result.current.query.isPending).toBe(true));
  expect(result.current.failure).toBe('HTTP 503');

  act(() => answer.resolve('two coins'));
  await waitFor(() => expect(result.current.query.data).toBe('two coins'));
  expect(result.current.failure).toBeNull();

  // A set that had an answer fails: its failure counts until the next answer.
  answer = Promise.withResolvers<string>();
  act(() => void result.current.query.refetch());
  act(() => answer.reject(new Error('HTTP 500')));
  await waitFor(() => expect(result.current.failure).toBe('HTTP 500'));
});
