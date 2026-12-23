// @vitest-environment jsdom
import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type NetworkConfiguration, defaultNetworksKeyedById } from '@leather.io/models';
import { resetOrdpoolPricesCache } from '@leather.io/services';

import { useHasDollarValue, useOrdpoolMarketDataQuery } from './ordpool-market-data.query';

/* HACK -- Cat21: the wallet's one BTC price: when an open window asks for it,
   how long it counts, and which networks have one. The price read is stubbed
   at `fetch`, its IO boundary; the clock is the test's. */

// The price helpers' package also loads the signing libraries, which jsdom
// cannot run; the price path calls nothing from them.
vi.mock('@leather.io/bitcoin', () => ({}));

const network = vi.hoisted(() => {
  const stub: { current: NetworkConfiguration | null } = { current: null };
  return stub;
});
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => network.current,
}));

// A real answer of https://api.ordpool.space/api/v1/prices, captured
// 2026-11-28T15:38:39Z with curl.
const CAPTURED_PRICES =
  '{"time":1795878000,"USD":59273,"EUR":54255,"GBP":45345,"CAD":84461,"CHF":49623,"AUD":89221,"JPY":9461860}';
const capturedAt = new Date('2026-11-28T15:38:39Z').getTime();
const minute = 60_000;

/** The captured answer with the time the backend would give it at `Date.now()`. */
function answerOfNow(): Response {
  const time = Math.floor(Date.now() / 1000);
  return new Response(JSON.stringify({ ...JSON.parse(CAPTURED_PRICES), time }));
}

function stubFetch(answer: () => Response) {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(answer()));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function busy(): Response {
  return new Response('busy', { status: 503 });
}

function wrapperOf(client = new QueryClient()) {
  client.mount();
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

async function pass(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers({ now: capturedAt });
  network.current = defaultNetworksKeyedById.mainnet;
  resetOrdpoolPricesCache();
  focusManager.setFocused(true);
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useOrdpoolMarketDataQuery', () => {
  it('gives BTC the price and never hands the cached BTC answer to another currency', async () => {
    stubFetch(() => new Response(CAPTURED_PRICES));
    const wrapper = wrapperOf();

    const btc = renderHook(() => useOrdpoolMarketDataQuery('BTC'), { wrapper });
    await pass(0);
    expect(btc.result.current.data?.USD).toBe(59273);

    const stx = renderHook(() => useOrdpoolMarketDataQuery('STX'), { wrapper });
    expect(stx.result.current.data).toBeUndefined();
    expect(stx.result.current.fetchStatus).toBe('idle');
  });

  it.each(['testnet', 'testnet4', 'signet'] as const)(
    'has no price on %s and asks for none',
    async id => {
      network.current = defaultNetworksKeyedById[id];
      const fetchMock = stubFetch(answerOfNow);
      const { result } = renderHook(() => useOrdpoolMarketDataQuery('BTC'), {
        wrapper: wrapperOf(),
      });
      await pass(20 * minute);
      expect(result.current.data).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it.each(['regtest', 'devnet', 'sbtcDevenv', 'sbtcTestnet'] as const)(
    'has the price on %s, as on mainnet',
    async id => {
      network.current = defaultNetworksKeyedById[id];
      stubFetch(answerOfNow);
      const { result } = renderHook(() => useOrdpoolMarketDataQuery('BTC'), {
        wrapper: wrapperOf(),
      });
      await pass(0);
      expect(result.current.data?.USD).toBe(59273);
    }
  );

  it('tells a network without dollars from a price that is missing', async () => {
    stubFetch(busy);
    function usePriceAndNetwork() {
      const { data } = useOrdpoolMarketDataQuery('BTC');
      return { hasPrice: data !== undefined, hasDollarValue: useHasDollarValue() };
    }
    const { result, rerender } = renderHook(usePriceAndNetwork, { wrapper: wrapperOf() });
    await pass(0);
    expect(result.current).toEqual({ hasPrice: false, hasDollarValue: true });
    network.current = defaultNetworksKeyedById.signet;
    rerender();
    expect(result.current).toEqual({ hasPrice: false, hasDollarValue: false });
  });

  it('hands no price read on mainnet to a test network', async () => {
    stubFetch(answerOfNow);
    const { result, rerender } = renderHook(() => useOrdpoolMarketDataQuery('BTC'), {
      wrapper: wrapperOf(),
    });
    await pass(0);
    expect(result.current.data?.USD).toBe(59273);
    network.current = defaultNetworksKeyedById.testnet;
    rerender();
    expect(result.current.data).toBeUndefined();
  });
});

describe('when an open window asks for the price', () => {
  it('once, then every ten minutes, for all who show it', async () => {
    const fetchMock = stubFetch(answerOfNow);
    const wrapper = wrapperOf();
    renderHook(() => useOrdpoolMarketDataQuery('BTC'), { wrapper });
    await pass(4 * minute);
    // Another part of the window starts to show the price: no request of its own.
    renderHook(() => useOrdpoolMarketDataQuery('BTC'), { wrapper });
    await pass(6 * minute - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await pass(10 * minute + 5);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('not while it is hidden, and once when it is visible again', async () => {
    const fetchMock = stubFetch(answerOfNow);
    renderHook(() => useOrdpoolMarketDataQuery('BTC'), { wrapper: wrapperOf() });
    await pass(minute);
    act(() => focusManager.setFocused(false));
    await pass(40 * minute);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => focusManager.setFocused(true));
    await pass(5 * minute);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a minute after a failure, however many show it, and not sooner', async () => {
    const fetchMock = stubFetch(busy);
    const wrapper = wrapperOf();
    renderHook(() => useOrdpoolMarketDataQuery('BTC'), { wrapper });
    await pass(20_000);
    renderHook(() => useOrdpoolMarketDataQuery('BTC'), { wrapper });
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await pass(40_000 - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await pass(5);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await pass(minute + 5);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('one request at a time while an answer is on its way', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => undefined));
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = wrapperOf();
    renderHook(() => useOrdpoolMarketDataQuery('BTC'), { wrapper });
    await pass(1000);
    renderHook(() => useOrdpoolMarketDataQuery('BTC'), { wrapper });
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await pass(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('how long a price counts', () => {
  it('stays through failed reads until it is three hours old, then there is none', async () => {
    let isBusy = false;
    stubFetch(() => (isBusy ? busy() : new Response(CAPTURED_PRICES)));
    const { result } = renderHook(() => useOrdpoolMarketDataQuery('BTC'), {
      wrapper: wrapperOf(),
    });
    await pass(0);
    isBusy = true;
    // The price is of 15:00:00Z.
    await pass(new Date('2026-11-28T18:00:00Z').getTime() - Date.now());
    expect(result.current.data?.USD).toBe(59273);
    await pass(1);
    expect(result.current.data).toBeUndefined();
  });

  it('a stored price older than that is never shown', () => {
    stubFetch(busy);
    const client = new QueryClient();
    client.setQueryData(['ordpool-prices', 'BTC'], JSON.parse(CAPTURED_PRICES), {
      updatedAt: capturedAt,
    });
    vi.setSystemTime(new Date('2026-11-28T18:00:01Z'));
    const { result } = renderHook(() => useOrdpoolMarketDataQuery('BTC'), {
      wrapper: wrapperOf(client),
    });
    expect(result.current.data).toBeUndefined();
  });

  it('a stored price that still counts is shown at once and asked for again when due', async () => {
    const fetchMock = stubFetch(answerOfNow);
    const client = new QueryClient();
    client.setQueryData(['ordpool-prices', 'BTC'], JSON.parse(CAPTURED_PRICES), {
      updatedAt: capturedAt,
    });
    vi.setSystemTime(capturedAt + 11 * minute);
    const { result } = renderHook(() => useOrdpoolMarketDataQuery('BTC'), {
      wrapper: wrapperOf(client),
    });
    expect(result.current.data?.USD).toBe(59273);
    await pass(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
