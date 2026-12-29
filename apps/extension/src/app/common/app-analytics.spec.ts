// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Money } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { useAccountScaledBalanceAnalytics } from './app-analytics';

const track = vi.hoisted(() => vi.fn());
vi.mock('@shared/utils/analytics', () => ({ analytics: { track } }));
vi.mock('@app/store', () => ({ store: {} }));

const btc = createBtcBalance(createMoney(120_000_000, 'BTC'));
const quote = vi.hoisted((): { current: Money | null } => ({ current: null }));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useBtcAccountBalance: () => ({
    state: 'success',
    value: {
      btc,
      unchecked: [],
      quote: quote.current && { totalBalance: quote.current, availableBalance: quote.current },
    },
  }),
}));
// The total is in BTC without a price.
vi.mock('@app/query/common/account-balance/account-balance.query', () => ({
  useAccountTotalBalance: () => ({ state: 'success', value: quote.current ?? btc.totalBalance }),
}));

beforeEach(() => {
  track.mockClear();
  quote.current = null;
});

describe('the balance the analytics client is given', () => {
  it('has the amount in dollars with a price', () => {
    quote.current = createMoney(6_000_000, 'USD');
    renderHook(() => useAccountScaledBalanceAnalytics({ fingerprint: 'f', accountIndex: 0 }));
    expect(track).toHaveBeenCalledTimes(1);
    expect(track.mock.calls[0][0]).toBe('balance_updated');
    expect(track.mock.calls[0][1]).toHaveProperty('usdBalance');
  });

  it('never has an amount in BTC as the one in dollars', () => {
    renderHook(() => useAccountScaledBalanceAnalytics({ fingerprint: 'f', accountIndex: 0 }));
    expect(track).not.toHaveBeenCalled();
  });
});
