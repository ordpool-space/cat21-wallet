// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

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

vi.mock('@app/query/common/market-data/market-data.query', () => ({
  useMarketData: () => ({ state: 'success', value: { price: createMoney(100_000, 'USD') } }),
}));
vi.mock('@app/query/assets/fungible-asset-info.query', () => ({
  useAssetDescription: () => ({ state: 'success', value: { description: 'Bitcoin' } }),
}));
vi.mock('@app/query/market-history/market-history.query', () => ({
  usePriceChangePercentage: () => change.current,
}));

describe('useTokenMarketInfo', () => {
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
});
