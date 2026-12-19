// @vitest-environment jsdom
import { type ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAccountDisplayName, useCurrentAccountDisplayName } from './use-account-names';

/**
 * Stacks is switched off in the CAT-21 wallet, so an account's name never
 * comes from a BNS name: both hooks name the account by its index, and the
 * BNS v2 client is never asked. The client is the IO boundary and is spied;
 * the current Stacks account and the network are the store reads the hooks
 * take, mocked to fixed values.
 */

const getNamesByAddress = vi.fn();
let currentAccount: { accountIndex: number; address: string } | undefined;

// The package barrel runs an ecc self-test that fails under jsdom; the hooks
// use only this one network-mode mapping from it.
vi.mock('@leather.io/bitcoin', () => ({
  bitcoinNetworkModeToCoreNetworkMode: (mode: string) =>
    mode === 'mainnet' ? 'mainnet' : 'testnet',
}));
vi.mock('@app/query/stacks/bns/bns-v2-client', () => ({
  useBnsV2Client: () => ({ getNamesByAddress }),
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useCurrentStacksAccount: () => currentAccount,
  useCurrentStacksAccountAddress: () => currentAccount?.address ?? '',
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { mode: 'mainnet' } } }),
}));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  getNamesByAddress.mockReset();
  getNamesByAddress.mockResolvedValue({ names: [{ full_name: 'satoshi.btc' }] });
});

/** Settled: a running query (the BNS lookup, if it were on) has answered. */
async function settled(result: { current: { isFetching: boolean } }) {
  await waitFor(() => expect(result.current.isFetching).toBe(false));
}

describe('account names with Stacks switched off', () => {
  // BNS v2 would answer `satoshi.btc` for every address, so a lookup that ran
  // shows up as that name instead of the index.
  it('names the current account by its index', async () => {
    currentAccount = { accountIndex: 2, address: 'SPS8CKF63P16J28AYF7PXW9E5AACH0NZNTEFWSFE' };
    const { result } = renderHook(() => useCurrentAccountDisplayName(), { wrapper });
    await settled(result);
    expect(result.current.data).toBe('Account 3');
    expect(getNamesByAddress.mock.calls).toEqual([]);
  });

  it('names a missing current account "Account"', async () => {
    currentAccount = undefined;
    const { result } = renderHook(() => useCurrentAccountDisplayName(), { wrapper });
    await settled(result);
    expect(result.current.data).toBe('Account');
  });

  it('names any account by the index it is given', async () => {
    const { result } = renderHook(
      () =>
        useAccountDisplayName({ address: 'SPS8CKF63P16J28AYF7PXW9E5AACH0NZNTEFWSFE', index: 0 }),
      { wrapper }
    );
    await settled(result);
    expect(result.current.data).toBe('Account 1');
    expect(getNamesByAddress.mock.calls).toEqual([]);
  });
});
