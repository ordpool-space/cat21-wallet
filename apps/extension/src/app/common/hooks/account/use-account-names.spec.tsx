// @vitest-environment jsdom
import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useAccountDisplayName, useCurrentAccountDisplayName } from './use-account-names';

/**
 * Both hooks name an account by its index alone. The current account is the store read the
 * hook takes, mocked to fixed values.
 */

const ADDRESS = 'SPS8CKF63P16J28AYF7PXW9E5AACH0NZNTEFWSFE';
let currentAccount: { accountIndex?: number; address: string } | undefined;

vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useCurrentStacksAccount: () => currentAccount,
}));

describe('account names', () => {
  it('names the current account by its index', () => {
    currentAccount = { accountIndex: 2, address: ADDRESS };
    const { result } = renderHook(() => useCurrentAccountDisplayName());
    expect(result.current.data).toBe('Account 3');
  });

  it('names a missing current account "Account"', () => {
    currentAccount = undefined;
    const { result } = renderHook(() => useCurrentAccountDisplayName());
    expect(result.current.data).toBe('Account');
  });

  it('names a current account without an index "Account"', () => {
    currentAccount = { address: ADDRESS };
    const { result } = renderHook(() => useCurrentAccountDisplayName());
    expect(result.current.data).toBe('Account');
  });

  it('names any account by the index it is given', () => {
    const { result } = renderHook(() => useAccountDisplayName({ index: 0 }));
    expect(result.current.data).toBe('Account 1');
  });

  it('takes no name from an answer that is in the query cache', () => {
    const client = new QueryClient();
    client.setQueryData(['get-bns-names-by-address', ADDRESS], { names: ['satoshi.btc'] });
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    }
    currentAccount = { accountIndex: 2, address: ADDRESS };
    const { result } = renderHook(
      () => [useCurrentAccountDisplayName().data, useAccountDisplayName({ index: 2 }).data],
      { wrapper }
    );
    expect(result.current).toEqual(['Account 3', 'Account 3']);
  });
});
