import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useOrdpoolMarketDataQuery } from './ordpool-market-data.query';

// A real answer of https://api.ordpool.space/api/v1/prices, captured
// 2026-11-28T15:38:39Z with curl.
const CAPTURED_PRICES =
  '{"time":1795878000,"USD":59273,"EUR":54255,"GBP":45345,"CAD":84461,"CHF":49623,"AUD":89221,"JPY":9461860}';

beforeEach(() => {
  // The minute the answer was captured.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-28T15:38:39Z') });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useOrdpoolMarketDataQuery', () => {
  it('gives BTC the price and never hands the cached BTC answer to another currency', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(new Response(CAPTURED_PRICES)))
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    }

    const btc = renderHook(() => useOrdpoolMarketDataQuery('BTC'), { wrapper });
    await waitFor(() => expect(btc.result.current.data?.USD).toBe(59273));

    const stx = renderHook(() => useOrdpoolMarketDataQuery('STX'), { wrapper });
    expect(stx.result.current.data).toBeUndefined();
    expect(stx.result.current.fetchStatus).toBe('idle');
  });
});
