// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCurrentUtxos } from './utxos.hooks';

/* HACK -- Cat21: the account's coin set has three states, and a read that
   failed is `unknown`, never an empty set and never the last set. The coin query is mocked at its
   boundary with the fields `toFetchState` reads; the services module is
   mocked as the cache and service collaborators the hook names. */

interface CoinQueryStub {
  data?: { available: object[] };
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  error: Error | null;
  refetch(): Promise<unknown>;
}

const query = vi.hoisted(() => {
  const stub: { current: CoinQueryStub } = {
    current: {
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: () => Promise.resolve(),
    },
  };
  return stub;
});

vi.mock('./utxos.query', () => ({ useGetAccountUtxosQuery: () => query.current }));
vi.mock('@leather.io/services', () => ({
  emptyUtxos: { available: [], confirmed: [], inbound: [], outbound: [] },
  getHttpCacheService: () => ({ clear: () => Promise.resolve() }),
  getUtxosService: () => ({ getAccountUtxos: () => Promise.resolve() }),
}));
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));
vi.mock('@app/services/accounts/use-native-segwit-account-request', () => ({
  useNativeSegwitAccountRequest: () => ({ account: {} }),
}));

const refetch = vi.fn(() => Promise.resolve());

beforeEach(() => {
  refetch.mockClear();
  query.current = { isLoading: false, isError: false, isFetching: false, error: null, refetch };
});

describe('useCurrentUtxos coin state', () => {
  it('is unknown, with the reason, when the read failed', () => {
    query.current = { ...query.current, isError: true, error: new Error('utxos: HTTP 503') };
    const { result } = renderHook(() => useCurrentUtxos());
    expect(result.current.coinState).toMatchObject({
      state: 'unknown',
      errorMessage: 'utxos: HTTP 503',
      isRetrying: false,
    });
  });

  it('asks the read again on retry, and says while it runs', () => {
    query.current = {
      ...query.current,
      isError: true,
      isFetching: true,
      error: new Error('utxos: HTTP 503'),
    };
    const { result } = renderHook(() => useCurrentUtxos());
    if (result.current.coinState.state !== 'unknown') throw new Error('expected unknown coins');
    expect(result.current.coinState.isRetrying).toBe(true);
    result.current.coinState.retry();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  // A coin set is picked from: after a failed read the last set may still list
  // a coin a broadcast spent, so it is unknown, not the last set.
  it('is unknown, with no coins to pick, when a later read fails', () => {
    query.current = {
      ...query.current,
      isError: true,
      error: new Error('utxos: HTTP 503'),
      data: { available: [{ txid: 'aa', vout: 0 }] },
    };
    const { result } = renderHook(() => useCurrentUtxos());
    expect(result.current.coinState).toMatchObject({ state: 'unknown' });
    expect(result.current.utxos.available).toEqual([]);
  });

  it('is known with the coins it read', () => {
    query.current = { ...query.current, data: { available: [{ txid: 'aa', vout: 0 }] } };
    const { result } = renderHook(() => useCurrentUtxos());
    expect(result.current.coinState).toEqual({ state: 'known' });
    expect(result.current.utxos.available).toEqual([{ txid: 'aa', vout: 0 }]);
  });

  it('is loading while the first read runs', () => {
    query.current = { ...query.current, isLoading: true };
    const { result } = renderHook(() => useCurrentUtxos());
    expect(result.current.coinState).toEqual({ state: 'loading' });
  });
});
