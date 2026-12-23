// @vitest-environment jsdom
import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useRetryHomeBalances } from './use-retry-home-balances';

/* HACK -- Cat21: "Try again" on Home reads again the one balance Home shows.
   The address scan and the query's key are the collaborators mocked here. */

const queryKey = ['btc-balances-service--get-btc-account-balance-without-quote', 'account'];
const forgetAddressScanFrontiers = vi.hoisted(() => vi.fn());
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers }));
vi.mock('@leather.io/queries', () => ({
  createBtcBalanceWithoutQuoteQueryConfig: () => ({ queryKey }),
}));
vi.mock('@app/hooks/use-user-settings', () => ({ useUserSettings: () => ({}) }));
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => ({}) }));

describe('useRetryHomeBalances', () => {
  it('reads the balance again, from a full scan, and leaves the price alone', async () => {
    const readBalance = vi.fn().mockResolvedValue('balance');
    const readPrice = vi.fn().mockResolvedValue('price');
    const client = new QueryClient();
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    }
    const { result } = renderHook(
      () => {
        useQuery({ queryKey, queryFn: readBalance });
        useQuery({ queryKey: ['ordpool-prices', 'BTC'], queryFn: readPrice });
        return useRetryHomeBalances();
      },
      { wrapper }
    );
    await waitFor(() => expect(result.current.isRetrying).toBe(false));
    act(() => result.current.retry());
    await waitFor(() => expect(readBalance).toHaveBeenCalledTimes(2));
    expect(forgetAddressScanFrontiers).toHaveBeenCalledTimes(1);
    expect(readPrice).toHaveBeenCalledTimes(1);
  });
});
