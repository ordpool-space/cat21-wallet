import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  fetchOrdpoolPrices,
  selectOrdpoolUsdPrice,
  useOrdpoolMarketDataQuery,
} from './ordpool-market-data.query';

// A real answer of https://api.ordpool.space/api/v1/prices, captured
// 2026-11-28T15:38:39Z with curl.
const CAPTURED_PRICES =
  '{"time":1795878000,"USD":59273,"EUR":54255,"GBP":45345,"CAD":84461,"CHF":49623,"AUD":89221,"JPY":9461860}';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchOrdpoolPrices', () => {
  it('asks ordpool’s API and reads the USD price from its answer', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(CAPTURED_PRICES, {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const prices = await fetchOrdpoolPrices();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.ordpool.space/api/v1/prices');
    expect(selectOrdpoolUsdPrice(prices)).toBe(59273);
  });

  it('rejects an error answer, so no price is shown', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('busy', { status: 503 }))
    );
    await expect(fetchOrdpoolPrices()).rejects.toThrow('ordpool prices: HTTP 503');
  });

  it('rejects an answer without a USD price', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('{"time":1795878000}', { status: 200 }))
    );
    await expect(fetchOrdpoolPrices()).rejects.toThrow();
  });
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
