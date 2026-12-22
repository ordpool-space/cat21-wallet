// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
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

/* HACK -- Cat21: "Try again" makes the next address scan a full one; the scan
   service is the module's IO boundary. */
const forgetAddressScanFrontiers = vi.hoisted(() => vi.fn());
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers }));
const keepCoins = vi.hoisted(() => vi.fn());
const getAccountUtxos = vi.hoisted(() => vi.fn());
vi.mock('./utxos.query', () => ({
  useGetAccountUtxosQuery: () => query.current,
  useKeepAccountUtxos: () => keepCoins,
}));
vi.mock('@leather.io/services', () => ({
  emptyUtxos: { available: [], confirmed: [], inbound: [], outbound: [] },
  getHttpCacheService: () => ({ clear: () => Promise.resolve() }),
  getUtxosService: () => ({ getAccountUtxos }),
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
  keepCoins.mockClear();
  getAccountUtxos.mockReset();
  forgetAddressScanFrontiers.mockClear();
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
    expect(forgetAddressScanFrontiers).toHaveBeenCalledTimes(1);
    expect(forgetAddressScanFrontiers.mock.invocationCallOrder[0]).toBeLessThan(
      refetch.mock.invocationCallOrder[0]
    );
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

  it('a fresh read is made once, and the query keeps what it found', async () => {
    const found = { available: [{ txid: 'bb', vout: 1 }] };
    getAccountUtxos.mockResolvedValue(found);
    const { result } = renderHook(() => useCurrentUtxos());
    await act(async () => expect(await result.current.readFreshUtxos()).toBe(found));
    expect(keepCoins).toHaveBeenCalledWith(found, expect.any(Number));
    expect(getAccountUtxos).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
  });

  it('each fresh read is kept with the order it started in, not the order it ended in', async () => {
    const answers: ((coins: object) => void)[] = [];
    getAccountUtxos.mockImplementation(() => new Promise(resolve => answers.push(resolve)));
    keepCoins.mockClear();
    const { result } = renderHook(() => useCurrentUtxos());
    const reads = [result.current.readFreshUtxos(), result.current.readFreshUtxos()];
    answers[1]({ available: [] });
    await reads[1];
    answers[0]({ available: [] });
    await reads[0];
    const [[, later], [, earlier]] = keepCoins.mock.calls;
    expect(earlier).toBeLessThan(later);
  });

  it('a fresh read that fails is named, and the query keeps nothing', async () => {
    getAccountUtxos.mockRejectedValue(new Error('HTTP 503'));
    const { result } = renderHook(() => useCurrentUtxos());
    await expect(result.current.readFreshUtxos()).rejects.toThrow('funding-read-failed: HTTP 503');
    expect(keepCoins).not.toHaveBeenCalled();
  });

  it('is loading while the first read runs', () => {
    query.current = { ...query.current, isLoading: true };
    const { result } = renderHook(() => useCurrentUtxos());
    expect(result.current.coinState).toEqual({ state: 'loading' });
  });
});
