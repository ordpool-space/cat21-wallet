// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { queryClient } from '@app/common/persistence';
import { accountUtxosQueryKeyHead } from '@app/query/bitcoin/utxos/utxos.query-key';

import { retryFailedBtcReads } from './retry-failed-btc-reads';

/* Real queries in the wallet's own query client, under the key heads its reads
   have. Each writes down its reads, in one list with the start of a new scan. */

const calls = vi.hoisted((): string[] => []);
vi.mock('@app/query/bitcoin/address-scan', () => ({
  forgetAddressScanFrontiers: () => calls.push('full scan'),
}));

const balance = 'btc-balances-service--get-btc-account-balance-without-quote';
const allCoins = `${accountUtxosQueryKeyHead} all`;
const paymentCoins = `${accountUtxosQueryKeyHead} payment`;
const price = 'market-data-service--get-market-data';

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/** What each read gives: an answer, or a failure for every name in it. */
const down = new Set<string>();

function useRead(name: string) {
  const [head, account] = name.split(' ');
  return useQuery({
    queryKey: [head, account, name],
    queryFn: () => {
      calls.push(name);
      return down.has(name) ? Promise.reject(new Error('request failed')) : Promise.resolve(name);
    },
    staleTime: Infinity,
    retry: false,
  });
}

function useScreen() {
  return {
    balance: useRead(balance),
    allCoins: useRead(allCoins),
    paymentCoins: useRead(paymentCoins),
    price: useRead(price),
  };
}

/** Closes the screen that was opened last. */
let leaveScreen: () => void;

async function openScreen(failed: string[]) {
  for (const name of failed) down.add(name);
  const { result, unmount } = renderHook(useScreen, { wrapper });
  await waitFor(() =>
    expect(Object.values(result.current).every(({ fetchStatus }) => fetchStatus === 'idle')).toBe(
      true
    )
  );
  down.clear();
  calls.length = 0;
  leaveScreen = unmount;
  return result;
}

beforeEach(() => {
  queryClient.clear();
  down.clear();
  calls.length = 0;
});

describe('retryFailedBtcReads', () => {
  it('reads the balance, all coins and the payment coins again with one press', async () => {
    const screen = await openScreen([balance, allCoins, paymentCoins]);
    expect(screen.current.balance.isError).toBe(true);
    expect(screen.current.allCoins.isError).toBe(true);
    expect(screen.current.paymentCoins.isError).toBe(true);

    act(() => retryFailedBtcReads(screen.current.balance));
    await waitFor(() => expect(screen.current.paymentCoins.data).toBe(paymentCoins));
    expect(screen.current.balance.data).toBe(balance);
    expect(screen.current.allCoins.data).toBe(allCoins);
    // One scan that is a full one, and each read once.
    expect(calls[0]).toBe('full scan');
    expect(calls.toSorted()).toEqual([balance, allCoins, paymentCoins, 'full scan'].toSorted());
  });

  it('reads nothing again that is known, and no price', async () => {
    const screen = await openScreen([allCoins, price]);
    act(() => retryFailedBtcReads(screen.current.allCoins));
    await waitFor(() => expect(screen.current.allCoins.data).toBe(allCoins));
    expect(calls).toEqual(['full scan', allCoins]);
    expect(screen.current.price.isError).toBe(true);
  });

  it('reads a set once that was known before its last read failed', async () => {
    const screen = await openScreen([]);
    down.add(allCoins);
    await act(() => screen.current.allCoins.refetch());
    await waitFor(() => expect(screen.current.allCoins.isError).toBe(true));
    expect(screen.current.allCoins.data).toBe(allCoins);
    down.clear();
    calls.length = 0;

    act(() => retryFailedBtcReads(screen.current.allCoins));
    await waitFor(() => expect(screen.current.allCoins.isError).toBe(false));
    expect(calls).toEqual(['full scan', allCoins]);
  });

  it('reads nothing for a screen that is closed', async () => {
    await openScreen([balance, allCoins, paymentCoins]);
    leaveScreen();
    const { result } = renderHook(() => useRead(balance), { wrapper });
    await waitFor(() => expect(result.current.data).toBe(balance));
    calls.length = 0;

    act(() => retryFailedBtcReads(result.current));
    await waitFor(() => expect(calls).toEqual(['full scan', balance]));
    expect(queryClient.getQueryState([accountUtxosQueryKeyHead, 'all', allCoins])?.status).toBe(
      'error'
    );
  });

  it('reads the shown one again when it ended without a failure', async () => {
    const screen = await openScreen([]);
    act(() => retryFailedBtcReads(screen.current.balance));
    await waitFor(() => expect(calls).toEqual(['full scan', balance]));
  });
});
