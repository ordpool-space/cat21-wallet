// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BtcBalance } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { useCurrentBtcBalance } from './btc-balance.hooks';

/* HACK -- Cat21: the current account's balance has three states, and a read
   that failed is `unknown`, never a 0 balance. The balance query is mocked at
   its boundary with the fields `toFetchState` reads. */

interface BalanceQueryStub {
  data?: { account: object; btc: BtcBalance; quote: BtcBalance };
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  error: Error | null;
  refetch(): Promise<unknown>;
}

const query = vi.hoisted(() => {
  const stub: { current: BalanceQueryStub } = {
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

vi.mock('./btc-balance.query', () => ({ useGetBtcAccountBalanceQuery: () => query.current }));
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));

const refetch = vi.fn(() => Promise.resolve());

beforeEach(() => {
  refetch.mockClear();
  query.current = { isLoading: false, isError: false, isFetching: false, error: null, refetch };
});

describe('useCurrentBtcBalance', () => {
  it('is unknown, with the reason, when the read failed', () => {
    query.current = { ...query.current, isError: true, error: new Error('utxos: HTTP 503') };
    const { result } = renderHook(() => useCurrentBtcBalance());
    expect(result.current).toMatchObject({
      state: 'unknown',
      errorMessage: 'utxos: HTTP 503',
      isRetrying: false,
    });
  });

  it('asks the read again on retry', () => {
    query.current = { ...query.current, isError: true, error: new Error('utxos: HTTP 503') };
    const { result } = renderHook(() => useCurrentBtcBalance());
    if (result.current.state !== 'unknown') throw new Error('expected an unknown balance');
    result.current.retry();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('says when a retry is running, so the screen can show it', () => {
    query.current = {
      ...query.current,
      isError: true,
      isFetching: true,
      error: new Error('utxos: HTTP 503'),
    };
    const { result } = renderHook(() => useCurrentBtcBalance());
    expect(result.current).toMatchObject({ state: 'unknown', isRetrying: true });
  });

  it('stays known with the last read when a later background read fails', () => {
    const btc = createBtcBalance(createMoney(12_345, 'BTC'));
    const quote = createBtcBalance(createMoney(1_234, 'USD'));
    query.current = {
      ...query.current,
      isError: true,
      error: new Error('utxos: HTTP 503'),
      data: { account: {}, btc, quote },
    };
    const { result } = renderHook(() => useCurrentBtcBalance());
    expect(result.current).toEqual({ state: 'known', btc, quote });
  });

  it('is unknown when the read ended with no balance and no error', () => {
    const { result } = renderHook(() => useCurrentBtcBalance());
    expect(result.current).toMatchObject({ state: 'unknown' });
  });

  it('is loading while the first read runs', () => {
    query.current = { ...query.current, isLoading: true };
    const { result } = renderHook(() => useCurrentBtcBalance());
    expect(result.current).toEqual({ state: 'loading' });
  });

  it('is known with the amounts the read returned', () => {
    const btc = createBtcBalance(createMoney(12_345, 'BTC'));
    const quote = createBtcBalance(createMoney(1_234, 'USD'));
    query.current = { ...query.current, data: { account: {}, btc, quote } };
    const { result } = renderHook(() => useCurrentBtcBalance());
    expect(result.current).toEqual({ state: 'known', btc, quote });
  });
});
