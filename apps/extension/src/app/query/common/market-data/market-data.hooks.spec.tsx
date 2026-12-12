// @vitest-environment jsdom
import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

/* HACK -- Cat21: without a price answer there is no price, never a price of
   0. The price read is stubbed at `fetch`, its IO boundary. */

// A real answer of https://api.ordpool.space/api/v1/prices, captured
// 2026-11-28T15:38:39Z with curl.
const CAPTURED_PRICES =
  '{"time":1795878000,"USD":59273,"EUR":54255,"GBP":45345,"CAD":84461,"CHF":49623,"AUD":89221,"JPY":9461860}';

// The price helpers' package also loads the signing libraries, which jsdom
// cannot run; the price path calls nothing from them.
vi.mock('@leather.io/bitcoin', () => ({}));

// `fetchOrdpoolPrices` keeps its last answer in its module; each test loads
// the modules fresh, so no answer carries over.
beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function hooks() {
  return import('./market-data.hooks');
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function priceRead(response: Response) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('useCryptoCurrencyMarketDataMeanAverage', () => {
  it('has no price when the price read fails', async () => {
    const fetchMock = priceRead(new Response('busy', { status: 503 }));
    const { useCryptoCurrencyMarketDataMeanAverage } = await hooks();
    const { result } = renderHook(() => useCryptoCurrencyMarketDataMeanAverage('BTC'), {
      wrapper,
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });

  it('has the price it read', async () => {
    priceRead(new Response(CAPTURED_PRICES));
    const { useCryptoCurrencyMarketDataMeanAverage } = await hooks();
    const { result } = renderHook(() => useCryptoCurrencyMarketDataMeanAverage('BTC'), {
      wrapper,
    });
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current?.price).toEqual(createMoney(59273_00, 'USD'));
  });
});

describe('useCalculateBitcoinFiatValue', () => {
  it('has no fiat value without a price, never $0', async () => {
    const fetchMock = priceRead(new Response('busy', { status: 503 }));
    const { useCalculateBitcoinFiatValue } = await hooks();
    const { result } = renderHook(() => useCalculateBitcoinFiatValue(), { wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(result.current(createMoney(100_000, 'BTC'))).toBeNull();
  });

  it('values sats at the price it read', async () => {
    priceRead(new Response(CAPTURED_PRICES));
    const { useCalculateBitcoinFiatValue } = await hooks();
    const { result } = renderHook(() => useCalculateBitcoinFiatValue(), { wrapper });
    await waitFor(() => expect(result.current(createMoney(100_000, 'BTC'))).not.toBeNull());
    // 100 000 sats at 59 273 USD per BTC: 59.273 USD, in cents.
    expect(result.current(createMoney(100_000, 'BTC'))?.amount.toNumber()).toBe(5927.3);
  });
});
