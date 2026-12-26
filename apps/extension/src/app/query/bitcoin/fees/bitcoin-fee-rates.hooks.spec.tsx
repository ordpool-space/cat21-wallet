// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useBitcoinFeeRates } from './bitcoin-fee-rates.hooks';

/**
 * `enabled` reaches the fee-rate query: while it is false the network is not
 * asked. The fee-rate client is mocked at its IO boundary.
 */

const fetchBitcoinFeeRates = vi.hoisted(() => vi.fn());

vi.mock('@leather.io/services', () => ({
  getOrdpoolFeeRatesClient: () => ({ fetchBitcoinFeeRates }),
}));
vi.mock('@app/hooks/use-user-settings', () => ({
  useUserSettings: () => ({ network: { id: 'mainnet' } }),
}));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useBitcoinFeeRates', () => {
  it('asks the network for no fee rates while not enabled, and for them once enabled', async () => {
    fetchBitcoinFeeRates.mockResolvedValue({
      high: { rate: 3 },
      standard: { rate: 2 },
      low: { rate: 1 },
    });
    const { result, rerender } = renderHook(({ enabled }) => useBitcoinFeeRates({ enabled }), {
      wrapper,
      initialProps: { enabled: false },
    });
    expect(result.current.fetchStatus).toBe('idle');
    expect(fetchBitcoinFeeRates).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchBitcoinFeeRates).toHaveBeenCalledTimes(1);
  });
});
