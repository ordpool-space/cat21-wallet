// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';
import type { BtcAccountBalanceWithoutQuote } from '@leather.io/services';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { useCurrentBtcBalance } from './btc-balance.hooks';

/* HACK -- Cat21: the current account's balance has three states, and a read
   that failed is `unknown`, never a 0 balance. The balance query is mocked at
   its boundary with the fields `toFetchState` reads. */

interface BalanceQueryStub {
  data?: BtcAccountBalanceWithoutQuote;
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

/* HACK -- Cat21: "Try again" makes the next address scan a full one; the scan
   service is the module's IO boundary. */
const forgetAddressScanFrontiers = vi.hoisted(() => vi.fn());
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers }));
vi.mock('./btc-balance.query', () => ({
  useGetBtcAccountBalanceWithoutQuoteQuery: () => ({
    query: query.current,
    lastFailure: query.current.error,
  }),
}));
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
  forgetAddressScanFrontiers.mockClear();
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
    expect(forgetAddressScanFrontiers).toHaveBeenCalledTimes(1);
    expect(forgetAddressScanFrontiers.mock.invocationCallOrder[0]).toBeLessThan(
      refetch.mock.invocationCallOrder[0]
    );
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
    query.current = {
      ...query.current,
      isError: true,
      error: new Error('utxos: HTTP 503'),
      data: { btc, unchecked: [] },
    };
    const { result } = renderHook(() => useCurrentBtcBalance());
    expect(result.current).toEqual({ state: 'known', btc, unchecked: [] });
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

  // The service's BTC-only balance is handed on as it is: the one sum both
  // balance methods share (btc-balances.service.spec.ts) is the only sum.
  it('is known with the amounts the read returned, unchanged', () => {
    const btc = createBtcBalance(createMoney(12_345, 'BTC'));
    query.current = { ...query.current, data: { btc, unchecked: [] } };
    const { result } = renderHook(() => useCurrentBtcBalance());
    expect(result.current).toEqual({ state: 'known', btc, unchecked: [] });
  });
});

describe('useCurrentBtcBalance: unchecked coins', () => {
  it('a known balance carries the unchecked coins of the read', () => {
    const btc = createBtcBalance(createMoney(12_345, 'BTC'));
    const coin: OwnedUtxo = {
      txid: 'd'.repeat(64),
      vout: 0,
      value: 8_000,
      height: 840_000,
      address: 'bc1qtest',
      path: "m/84'/0'/0'/0/0",
      keyOrigin: '00000000/84h/0h/0h/0/0',
    };
    const unchecked = [{ utxo: coin, cause: 'cat21-ord answered HTTP 503' }];
    query.current = { ...query.current, data: { btc, unchecked } };
    const { result } = renderHook(() => useCurrentBtcBalance());
    expect(result.current).toEqual({ state: 'known', btc, unchecked });
  });
});
