// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider, onlineManager, useQuery } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { toFetchState } from '@app/services/fetch-state';

import { isActivityNotRead } from './activity-not-read.utils';

/* HACK -- Cat21: the states come from react-query itself, with and without a network. */

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

function renderRead(read: () => Promise<string[]>, enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  // react-query renders again only for the fields a render has read; here the tests read them.
  return renderHook(
    () => useQuery({ queryKey: ['activity'], queryFn: read, enabled, notifyOnChangeProps: 'all' }),
    { wrapper }
  ).result;
}

describe('isActivityNotRead', () => {
  it('a first read that waits for the network is not read, as a balance in that state', () => {
    onlineManager.setOnline(false);
    const query = renderRead(() => Promise.resolve([]));
    expect(query.current.fetchStatus).toBe('paused');
    expect(isActivityNotRead(query.current)).toBe(true);
    expect(toFetchState(query.current)).toEqual({ state: 'error', errorMessage: '' });
  });

  it('a failed read is not read', async () => {
    const query = renderRead(() => Promise.reject(new Error('HTTP 503')));
    await waitFor(() => expect(query.current.isError).toBe(true));
    expect(isActivityNotRead(query.current)).toBe(true);
  });

  it('a read that answered with no entry is read, also when the network goes', async () => {
    const query = renderRead(() => Promise.resolve([]));
    await waitFor(() => expect(query.current.data).toEqual([]));
    onlineManager.setOnline(false);
    void query.current.refetch();
    await waitFor(() => expect(query.current.isPaused).toBe(true));
    expect(isActivityNotRead(query.current)).toBe(false);
  });

  it('a disabled read is not one that failed, also without a network', () => {
    onlineManager.setOnline(false);
    const query = renderRead(() => Promise.resolve([]), false);
    expect(query.current.status).toBe('pending');
    expect(isActivityNotRead(query.current)).toBe(false);
  });
});
