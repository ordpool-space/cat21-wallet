// @vitest-environment jsdom
import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { type AccountRequest, type UtxoTotals } from '@leather.io/services';

import { useGetAccountUtxosQuery, useKeepAccountUtxos } from './utxos.query';
import { startCoinRead } from './utxos.read-order';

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
    await act(async () => result.current.keep(found, startCoinRead()));
    await waitFor(() => expect(result.current.query.isError).toBe(false));
    expect(result.current.query.data).toBe(found);
    expect(getAccountUtxos).toHaveBeenCalledTimes(1);
  });

  /** The query tells its readers in a later task. */
  function settled() {
    return new Promise(resolve => setTimeout(resolve, 10));
  }

  /** The account's query with its own reads answered by hand, in the order they start. */
  async function openWithReads() {
    const answers: ((coins: object) => void)[] = [];
    getAccountUtxos
      .mockReset()
      .mockImplementation(() => new Promise(resolve => answers.push(resolve)));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(
      () => {
        const { data, isError, refetch } = useGetAccountUtxosQuery(REQUEST);
        return { query: { data, isError, refetch }, keep: useKeepAccountUtxos(REQUEST) };
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      }
    );
    await waitFor(() => expect(answers).toHaveLength(1));
    async function answer(read: number, coins: object) {
      await act(async () => {
        answers[read](coins);
        await settled();
      });
    }
    async function keep(coins: UtxoTotals, start: number) {
      await act(async () => {
        await result.current.keep(coins, start);
        await settled();
      });
    }
    return { result, answers, answer, keep };
  }

  function coinsOf(txid: string) {
    return {
      ...EMPTY,
      available: [{ txid, vout: 0, value: 1_000, address: '', path: '', keyOrigin: '' }],
    };
  }
  const FIRST = coinsOf('a1');
  const OLD = coinsOf('b2');
  const NEW = coinsOf('c3');

  it('of two overlapping reads the later started one stays, whichever ends last', async () => {
    const { result, answer, keep } = await openWithReads();
    await answer(0, FIRST);
    const first = startCoinRead();
    const second = startCoinRead();
    await keep(NEW, second);
    await keep(OLD, first);
    expect(result.current.query.data).toEqual(NEW);
  });

  it('the query’s own read that started before does not replace a fresh one', async () => {
    const { result, answer, keep } = await openWithReads();
    await keep(NEW, startCoinRead());
    expect(result.current.query.data).toEqual(NEW);
    await answer(0, OLD);
    expect(result.current.query.data).toEqual(NEW);
    expect(result.current.query.isError).toBe(false);
  });

  it('a fresh read that started before the query’s own does not replace it', async () => {
    const { result, answers, answer, keep } = await openWithReads();
    await answer(0, FIRST);
    const fresh = startCoinRead();
    act(() => void result.current.query.refetch());
    await waitFor(() => expect(answers).toHaveLength(2));
    await answer(1, NEW);
    await keep(OLD, fresh);
    expect(result.current.query.data).toEqual(NEW);
  });

  it('the query’s own later read goes on beside a fresh one, and its coins count', async () => {
    const { result, answers, answer, keep } = await openWithReads();
    await answer(0, FIRST);
    const fresh = startCoinRead();
    act(() => void result.current.query.refetch());
    await waitFor(() => expect(answers).toHaveLength(2));
    await keep(OLD, fresh);
    expect(result.current.query.data).toEqual(OLD);
    await answer(1, NEW);
    expect(result.current.query.data).toEqual(NEW);
  });
});
