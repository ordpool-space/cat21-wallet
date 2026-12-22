// @vitest-environment jsdom
import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { type AccountRequest } from '@leather.io/services';

import { useGetAccountUtxosQuery, useKeepAccountUtxos } from './utxos.query';

/** The coins a fresh read found replace the query's, a failed read included. */

const EMPTY = {
  confirmed: [],
  unspendable: [],
  inbound: [],
  outbound: [],
  protected: [],
  unchecked: [],
  dust: [],
};
const getAccountUtxos = vi.hoisted(() => vi.fn());
vi.mock('@leather.io/services', () => ({ getUtxosService: () => ({ getAccountUtxos }) }));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ id: 'mainnet' }),
}));

const REQUEST: AccountRequest = {
  account: { id: { fingerprint: 'f00dbabe', accountIndex: 0 } },
};

describe('useKeepAccountUtxos', () => {
  it('puts the coins into the account’s query and clears its failed read', async () => {
    getAccountUtxos.mockRejectedValue(new Error('HTTP 503'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(
      () => ({ query: useGetAccountUtxosQuery(REQUEST), keep: useKeepAccountUtxos(REQUEST) }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      }
    );
    await waitFor(() => expect(result.current.query.isError).toBe(true));
    const found = { ...EMPTY, available: [] };
    act(() => result.current.keep(found));
    await waitFor(() => expect(result.current.query.isError).toBe(false));
    expect(result.current.query.data).toBe(found);
    expect(getAccountUtxos).toHaveBeenCalledTimes(1);
  });
});
