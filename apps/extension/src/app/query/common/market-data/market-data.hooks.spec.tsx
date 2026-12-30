// @vitest-environment jsdom
import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetOrdpoolPricesCache } from '@leather.io/services';
import { createMoney } from '@leather.io/utils';

import {
  useBtcPrice,
  useCalculateBitcoinFiatValue,
  useCryptoCurrencyMarketDataMeanAverage,
} from './market-data.hooks';

/* HACK -- Cat21: without a price answer there is no price, never a price of
   0. The price read is stubbed at `fetch`, its IO boundary. */

// A real answer of https://api.ordpool.space/api/v1/prices, captured
// 2026-11-28T15:38:39Z with curl.
const CAPTURED_PRICES =
  '{"time":1795878000,"USD":59273,"EUR":54255,"GBP":45345,"CAD":84461,"CHF":49623,"AUD":89221,"JPY":9461860}';

// The price helpers' package also loads the signing libraries, which jsdom
// cannot run; the price path calls nothing from them.
vi.mock('@leather.io/bitcoin', () => ({}));

// `fetchOrdpoolPrices` keeps its last answer for all callers; each test
// drops it, so no answer carries over. The modules load once per file.
beforeEach(() => {
  resetOrdpoolPricesCache();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-28T15:38:39Z') });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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
    const { result } = renderHook(() => useCryptoCurrencyMarketDataMeanAverage('BTC'), {
      wrapper,
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });

  it('has the price it read', async () => {
    priceRead(new Response(CAPTURED_PRICES));
    const { result } = renderHook(() => useCryptoCurrencyMarketDataMeanAverage('BTC'), {
      wrapper,
    });
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current?.price).toEqual(createMoney(59273_00, 'USD'));
  });
});

describe('a price that counts for three hours', () => {
  const takenAt = 1_795_878_000_000;
  const threeHours = 3 * 60 * 60 * 1000;

  /** `useShown` in a window that starts at `now` with the price an earlier window stored. */
  function startWith<Shown>(useShown: () => Shown, now: number, price: typeof fetch) {
    // The clock of the other tests fakes the date alone, and a second one does not replace it.
    vi.useRealTimers();
    vi.useFakeTimers({ now });
    vi.stubGlobal('fetch', price);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['ordpool-prices', 'BTC'], JSON.parse(CAPTURED_PRICES), {
      updatedAt: now - 5 * 60_000,
    });
    return renderHook(useShown, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    }).result;
  }
  function startWithStoredPrice(now: number, price: typeof fetch) {
    return startWith(useBtcPrice, now, price);
  }
  const inDollars = createMoney(59273_00, 'USD');

  function never() {
    return new Promise<never>(() => undefined);
  }
  function down() {
    return Promise.resolve(new Response('busy', { status: 503 }));
  }
  function pass(ms: number) {
    return act(() => vi.advanceTimersByTimeAsync(ms));
  }

  it.each([
    ['a minute before', takenAt + threeHours - 60_000],
    ['to the millisecond', takenAt + threeHours],
    ['with a clock three hours behind', takenAt - threeHours],
  ])('is shown after a start %s', (_, now) => {
    const shown = startWithStoredPrice(now, never);
    expect(shown.current).toMatchObject({ isLoading: false, price: { price: inDollars } });
  });

  it.each([
    ['a millisecond later', takenAt + threeHours + 1],
    ['the next day', takenAt + 24 * 60 * 60 * 1000],
    ['with a clock further behind', takenAt - threeHours - 1],
  ])('is not shown after a start %s, and the one that is read is', async (_, now) => {
    const read = Promise.withResolvers<Response>();
    const shown = startWithStoredPrice(now, () => read.promise);
    expect(shown.current).toEqual({ isLoading: true, price: null });
    read.resolve(Response.json({ time: Math.floor(now / 1000), USD: 60_000 }));
    await pass(100);
    expect(shown.current).toMatchObject({
      isLoading: false,
      price: { price: createMoney(60_000_00, 'USD') },
    });
  });

  it('goes from an open window at that millisecond, and no failed read keeps it', async () => {
    const shown = startWithStoredPrice(takenAt + threeHours - 150_000, down);
    await pass(150_000);
    expect(shown.current.price?.price).toEqual(inDollars);
    await pass(1);
    expect(shown.current).toEqual({ isLoading: false, price: null });
  });

  // A sleep moves the clock, and no timer runs in it. This screen reads no price again, so
  // nothing else draws it anew.
  it.each([
    ['of waking up from a sleep', takenAt + threeHours],
    ['of a clock set back', takenAt - threeHours - 60_001],
  ])('goes from an open window within a minute %s', async (_, clock) => {
    const shown = startWith(
      () => useCryptoCurrencyMarketDataMeanAverage('BTC'),
      takenAt + 60_000,
      down
    );
    await pass(1_000);
    vi.setSystemTime(clock);
    expect(shown.current?.price).toEqual(inDollars);
    await pass(60_000);
    expect(shown.current).toBeNull();
  });

  it('is not taken from a server whose price stopped', async () => {
    const shown = startWithStoredPrice(takenAt + 2 * threeHours, () =>
      Promise.resolve(new Response(CAPTURED_PRICES))
    );
    await pass(100);
    expect(shown.current).toEqual({ isLoading: false, price: null });
  });
});

describe('useCalculateBitcoinFiatValue', () => {
  it('has no fiat value without a price, never $0', async () => {
    const fetchMock = priceRead(new Response('busy', { status: 503 }));
    const { result } = renderHook(() => useCalculateBitcoinFiatValue(), { wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(result.current(createMoney(100_000, 'BTC'))).toBeNull();
  });

  it('values sats at the price it read', async () => {
    priceRead(new Response(CAPTURED_PRICES));
    const { result } = renderHook(() => useCalculateBitcoinFiatValue(), { wrapper });
    await waitFor(() => expect(result.current(createMoney(100_000, 'BTC'))).not.toBeNull());
    // 100 000 sats at 59 273 USD per BTC: 59.273 USD, in cents.
    expect(result.current(createMoney(100_000, 'BTC'))?.amount.toNumber()).toBe(5927.3);
  });
});
