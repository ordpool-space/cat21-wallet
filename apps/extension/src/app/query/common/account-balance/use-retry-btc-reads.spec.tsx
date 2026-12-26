// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { accountUtxosQueryKeyHead } from '@app/query/bitcoin/utxos/utxos.query-key';

import { useRetryBtcReads } from './use-retry-btc-reads';

/* HACK -- Cat21: "Try again" for an unknown BTC amount reads again exactly the
   queries that read the account's coins or a BTC balance from them, under
   the key heads the wallet's queries use, and nothing else. Real queries in a
   real query client; each counts its reads. */

// The coin query's head comes from the query itself, so a renamed key keeps
// Try again in step; the balance heads are the queries package's prefixes.
const keyHeads = [
  accountUtxosQueryKeyHead,
  'btc-balances-service--get-btc-account-balance',
  'btc-balances-service--get-btc-account-balance-without-quote',
  'account-balances-service--get-available-balance',
  'account-balances-service--get-total-balance',
  'market-data-service--get-market-data',
];

describe('useRetryBtcReads', () => {
  it('reads every coin and BTC balance query again, and no other', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const reads = new Map<string, number>();
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    }
    function useCountedRead(head: string) {
      useQuery({
        queryKey: [head, 'account'],
        queryFn: () => {
          reads.set(head, (reads.get(head) ?? 0) + 1);
          return Promise.resolve(head);
        },
      });
    }
    const { result } = renderHook(
      () => {
        useCountedRead(keyHeads[0]);
        useCountedRead(keyHeads[1]);
        useCountedRead(keyHeads[2]);
        useCountedRead(keyHeads[3]);
        useCountedRead(keyHeads[4]);
        useCountedRead(keyHeads[5]);
        return useRetryBtcReads();
      },
      { wrapper }
    );
    // Every query has read once before Try again.
    await waitFor(() => expect(reads.size).toBe(keyHeads.length));
    const before = new Map(reads);
    await act(async () => {
      result.current.retry();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    const again = keyHeads.filter(head => (reads.get(head) ?? 0) > (before.get(head) ?? 0));
    expect(again).toEqual(keyHeads.slice(0, 5));
  });
});

describe('useRetryBtcReads: busy', () => {
  /** One balance query whose reads wait until the test lets them finish. */
  function setup() {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const pending: (() => void)[] = [];
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    }
    const hook = renderHook(
      () => {
        useQuery({
          queryKey: ['btc-balances-service--get-btc-account-balance', 'account'],
          queryFn: () => new Promise<string>(resolve => pending.push(() => resolve('read'))),
        });
        return useRetryBtcReads();
      },
      { wrapper }
    );
    async function finishReads() {
      await act(async () => {
        for (const finish of pending.splice(0)) finish();
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }
    return { client, hook, pending, finishReads };
  }

  it('is not busy while a balance reads in the background', async () => {
    const { client, hook, pending, finishReads } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));
    await finishReads();
    await act(async () => {
      void client.refetchQueries();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(pending).toHaveLength(1);
    expect(hook.result.current.isRetrying).toBe(false);
    await finishReads();
  });

  it('stays busy until the last of two Try agains settles', async () => {
    const { hook, pending, finishReads } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));
    await finishReads();
    await act(async () => {
      hook.result.current.retry();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await act(async () => {
      hook.result.current.retry();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    // The second Try again cancelled the first one's read; the second reads on.
    expect(pending.length).toBeGreaterThan(0);
    expect(hook.result.current.isRetrying).toBe(true);
    await finishReads();
    expect(hook.result.current.isRetrying).toBe(false);
  });

  it('is busy from Try again until its reads settle', async () => {
    const { hook, pending, finishReads } = setup();
    await waitFor(() => expect(pending).toHaveLength(1));
    await finishReads();
    await act(async () => {
      hook.result.current.retry();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(hook.result.current.isRetrying).toBe(true);
    await finishReads();
    expect(hook.result.current.isRetrying).toBe(false);
  });
});
