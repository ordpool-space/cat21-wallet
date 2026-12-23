// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { btcAsset } from '@leather.io/constants';
import { createMoney } from '@leather.io/utils';

import { useTokenMarketInfo } from './use-token-market-info';

/* HACK -- Cat21: a 24h change that could not be read is undefined (shown as
   "Unknown"), never 0. The three queries are mocked at their boundary in the
   fetch-state shape they return. */

const change = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});

const marketData = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});
const changeRead = vi.hoisted(() => vi.fn());
vi.mock('@app/query/common/market-data/market-data.query', () => ({
  useMarketData: () => marketData.current,
}));
vi.mock('@app/query/assets/fungible-asset-info.query', () => ({
  useAssetDescription: () => ({ state: 'success', value: { description: 'Bitcoin' } }),
}));
vi.mock('@app/query/market-history/market-history.query', () => ({
  usePriceChangePercentage: (_asset: unknown, options: unknown) => {
    changeRead(options);
    return change.current;
  },
}));

beforeEach(() => {
  marketData.current = { state: 'success', value: { price: createMoney(100_000, 'USD') } };
  changeRead.mockClear();
});

describe('useTokenMarketInfo', () => {
  it('has no change without a price and asks for none', () => {
    marketData.current = { state: 'error', errorMessage: 'No price' };
    change.current = { state: 'success', value: 2 };
    const { result } = renderHook(() => useTokenMarketInfo(btcAsset));
    expect(result.current.price).toBeUndefined();
    expect(result.current.changePercent).toBeUndefined();
    expect(result.current.priceChangeDelta).toBeUndefined();
    expect(changeRead).toHaveBeenCalledWith({ enabled: false });
  });

  it('reports no change percent when the change read failed', () => {
    change.current = { state: 'error', errorMessage: 'HTTP 503' };
    const { result } = renderHook(() => useTokenMarketInfo(btcAsset));
    expect(result.current.changePercent).toBeUndefined();
    expect(result.current.priceChangeDelta).toBeUndefined();
  });

  it('reports the change percent it read', () => {
    change.current = { state: 'success', value: 2 };
    const { result } = renderHook(() => useTokenMarketInfo(btcAsset));
    expect(result.current.changePercent).toBe(2);
  });

  it('reports a flat day as 0, which is a reading, not a failure', () => {
    change.current = { state: 'success', value: 0 };
    const { result } = renderHook(() => useTokenMarketInfo(btcAsset));
    expect(result.current.changePercent).toBe(0);
  });

  // The price is $1 000.00 now (the mocked market data); +25 % means $800.00 a
  // day before, so the change is $200.00, not 25 % of today's price.
  it('gives the change in dollars against the price a day before', () => {
    change.current = { state: 'success', value: 25 };
    const { result } = renderHook(() => useTokenMarketInfo(btcAsset));
    expect(result.current.priceChangeDelta).toBe('$200.00');
  });

  it('gives no dollar change for a fall of 100 %, with no price a day before to measure', () => {
    change.current = { state: 'success', value: -100 };
    const { result } = renderHook(() => useTokenMarketInfo(btcAsset));
    expect(result.current.priceChangeDelta).toBeUndefined();
  });
});
