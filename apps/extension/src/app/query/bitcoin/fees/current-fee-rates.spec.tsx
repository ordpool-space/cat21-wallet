// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBitcoinFeeRatesQueryKey } from '@leather.io/queries';

import { useCurrentFeeRates, useFeeRatesAtClick } from './current-fee-rates';

/**
 * How old the fee rates of a send may be, and how they are asked for. The real
 * query runs over a mocked fee-rate client, its IO boundary.
 */
const fetchBitcoinFeeRates = vi.hoisted(() => vi.fn());
vi.mock('@leather.io/services', () => ({
  getOrdpoolFeeRatesClient: () => ({ fetchBitcoinFeeRates }),
}));
const settings = vi.hoisted(() => ({ network: { id: 'mainnet' } }));
vi.mock('@app/hooks/use-user-settings', () => ({ useUserSettings: () => settings }));

const rates = { high: { rate: 3 }, standard: { rate: 2 }, low: { rate: 1 } };
const MINUTE = 60_000;
const START = new Date('2026-12-22T12:00:00Z').getTime();

function outage() {
  fetchBitcoinFeeRates.mockRejectedValue(new Error('HTTP 503'));
}

/** Opens a window with `parts` readers over a store that holds rates answered at `answeredAt`. */
function openWindow({ answeredAt, parts = 1 }: { answeredAt?: number; parts?: number } = {}) {
  const client = new QueryClient();
  if (answeredAt !== undefined) {
    client.setQueryData(
      createBitcoinFeeRatesQueryKey(
        settings as Parameters<typeof createBitcoinFeeRatesQueryKey>[0]
      ),
      rates,
      { updatedAt: answeredAt }
    );
  }
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  function openClick() {
    return renderHook(() => useFeeRatesAtClick(), { wrapper }).result;
  }
  function openPart() {
    return renderHook(() => useCurrentFeeRates({ enabled: true }), { wrapper }).result;
  }
  const readers = Array.from({ length: parts }, openPart);
  return { read: readers[0], openPart, openClick };
}

async function pass(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  fetchBitcoinFeeRates.mockReset().mockResolvedValue(rates);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the age of the fee rates', () => {
  it('prices a send up to ten minutes after their answer and not beyond', async () => {
    const { read } = openWindow();
    await pass(10);
    expect(read.current.rates).toEqual(rates);
    outage();
    await pass(10 * MINUTE - 1_000);
    expect(read.current.rates).toEqual(rates);
    await pass(2_000);
    expect(read.current).toMatchObject({ rates: undefined, lastRates: rates, isUnknown: true });
  });

  it('ends at the ten minutes while the next answer is still on its way', async () => {
    const { read } = openWindow();
    await pass(10);
    fetchBitcoinFeeRates.mockReturnValue(new Promise(() => undefined));
    await pass(10 * MINUTE - 1_000);
    expect(read.current.rates).toEqual(rates);
    await pass(2_000);
    expect(read.current.rates).toBeUndefined();
  });

  it('has not begun while the first answer is on its way', async () => {
    fetchBitcoinFeeRates.mockReturnValue(new Promise(() => undefined));
    const { read } = openWindow();
    await pass(1_000);
    expect(read.current).toEqual({
      rates: undefined,
      lastRates: undefined,
      isLoading: true,
      isUnknown: false,
    });
  });

  it.each([
    ['just under ten minutes ago', START - 10 * MINUTE + 1_000, rates],
    ['just over ten minutes ago', START - 10 * MINUTE - 1_000, undefined],
    ['at a time that lies ahead', START + 1_000, undefined],
  ])('counts from the answer for rates of an earlier window, %s', (_, answeredAt, expected) => {
    fetchBitcoinFeeRates.mockReturnValue(new Promise(() => undefined));
    const { read } = openWindow({ answeredAt });
    expect(read.current.rates).toEqual(expected);
    expect(read.current).toMatchObject({ isLoading: expected === undefined, isUnknown: false });
  });

  it('says the rates are not known only once the request of this window failed', async () => {
    fetchBitcoinFeeRates.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 5_000));
      throw new Error('HTTP 503');
    });
    const { read } = openWindow({ answeredAt: START - 11 * MINUTE });
    await pass(1_000);
    expect(read.current).toMatchObject({ isLoading: true, isUnknown: false });
    await pass(5_000);
    expect(read.current).toMatchObject({ isLoading: false, isUnknown: true });
  });
});

describe('the fee rates at a click', () => {
  it('are current for ten minutes, also without a render since', async () => {
    const { openClick } = openWindow();
    await pass(10);
    const click = openClick();
    expect(click.current.readNow()).toEqual(rates);
    // The computer sleeps: the clock moves, no timer runs.
    vi.setSystemTime(START + 10 * MINUTE - 1_000);
    expect(click.current.readNow()).toEqual(rates);
    vi.setSystemTime(START + 8 * 60 * MINUTE);
    expect(click.current.peek()).toBeNull();
  });

  it('are none when their answer lies ahead', async () => {
    const { openClick } = openWindow();
    await pass(10);
    const click = openClick();
    vi.setSystemTime(START - MINUTE);
    expect(click.current.peek()).toBeNull();
  });

  it('render the screen again when they are too old', async () => {
    const { read, openClick } = openWindow();
    await pass(10);
    const click = openClick();
    const before = click.current;
    vi.setSystemTime(START + 11 * MINUTE);
    act(() => void click.current.readNow());
    expect(click.current).not.toBe(before);
    expect(read.current.rates).toEqual(rates);
  });
});

describe('a window that was hidden for longer than ten minutes', () => {
  it('is loading until the next answer', async () => {
    const { read } = openWindow();
    await pass(10);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await pass(11 * MINUTE);
    expect(read.current).toMatchObject({ rates: undefined, isLoading: true, isUnknown: false });
    visibility.mockReturnValue('visible');
    await pass(16_000);
    expect(read.current).toMatchObject({ rates, isLoading: false, isUnknown: false });
  });
});

describe('asking for the fee rates again', () => {
  it('every 15 seconds in an outage, every two minutes after the answer', async () => {
    outage();
    const { read } = openWindow({ parts: 3 });
    await pass(10);
    expect(read.current.isUnknown).toBe(true);
    expect(fetchBitcoinFeeRates).toHaveBeenCalledTimes(1);
    await pass(4 * 15_000);
    expect(read.current.isUnknown).toBe(true);
    expect(fetchBitcoinFeeRates).toHaveBeenCalledTimes(5);

    fetchBitcoinFeeRates.mockClear().mockResolvedValue(rates);
    await pass(15_000);
    expect(read.current).toMatchObject({ rates, isUnknown: false });
    expect(fetchBitcoinFeeRates).toHaveBeenCalledTimes(1);
    await pass(2 * MINUTE - 5_000);
    expect(fetchBitcoinFeeRates).toHaveBeenCalledTimes(1);
    await pass(10_000);
    expect(fetchBitcoinFeeRates).toHaveBeenCalledTimes(2);
  });

  it('at one moment for every part of a window, whenever it opened', async () => {
    outage();
    const { openPart } = openWindow();
    await pass(7_000);
    openPart();
    await pass(14_000);
    expect(fetchBitcoinFeeRates).toHaveBeenCalledTimes(2);
    await pass(2_000);
    expect(fetchBitcoinFeeRates).toHaveBeenCalledTimes(3);
  });

  it('with one request at a time, also when an answer takes long', async () => {
    let running = 0;
    let most = 0;
    fetchBitcoinFeeRates.mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise(resolve => setTimeout(resolve, 40_000));
      running--;
      throw new Error('HTTP 503');
    });
    openWindow({ parts: 3 });
    await pass(5 * MINUTE);
    expect(most).toBe(1);
    expect(fetchBitcoinFeeRates.mock.calls.length).toBeGreaterThan(3);
  });
});
