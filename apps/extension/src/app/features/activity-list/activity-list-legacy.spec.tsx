// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ActivityListLegacy } from './activity-list-legacy';

/* The history on Home with the real queries. Only the bitcoin API and the addresses are given. */

const given = vi.hoisted(() => ({
  read: () => Promise.reject<object[]>(new Error('not set')),
  reads: [''],
  taproot: 'bc1ptaproot',
}));
vi.mock('@app/query/bitcoin/clients/bitcoin-client', () => ({
  useBitcoinClient: () => ({
    networkName: 'mainnet',
    addressApi: {
      getTransactionsByAddress: (address: string) => (given.reads.push(address), given.read()),
    },
  }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => ({
  useHasCurrentBitcoinAccount: () => true,
  useZeroIndexTaprootAddress: () => given.taproot,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitIndexZeroPayer: () => ({ address: 'bc1qsegwit' }),
}));
vi.mock('@app/components/loading-spinner', () => ({ LoadingSpinner: () => <p>Loading</p> }));
vi.mock('./components/activity-empty', () => ({ ActivityEmpty: () => <p>No activity yet</p> }));
vi.mock('./components/transaction-list/transaction-list', () => ({ TransactionList: () => null }));
vi.mock('./components/pending-transaction-list/pending-transaction-list', () => ({
  PendingTransactionList: () => null,
}));

let client: QueryClient;
function screenOf(key: string) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ActivityListLegacy key={key} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}
async function pass() {
  await act(() => vi.advanceTimersByTimeAsync(1));
}

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  given.reads = [];
  given.taproot = 'bc1ptaproot';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('goes on loading on a page drawn anew, and is empty only once it is read', async () => {
  const answer = Promise.withResolvers<object[]>();
  given.read = () => answer.promise;
  const { rerender } = render(screenOf('first'));
  await pass();
  rerender(screenOf('next'));
  await pass();
  expect(given.reads).toHaveLength(4);
  expect(screen.getByText('Loading')).toBeDefined();
  expect(screen.queryByText('No activity yet')).toBeNull();

  answer.resolve([]);
  await pass();
  expect(screen.getByText('No activity yet')).toBeDefined();
});

it('does not wait for an address the account does not have', async () => {
  given.taproot = '';
  given.read = () => Promise.resolve([]);
  render(screenOf('first'));
  await pass();
  expect(given.reads).toEqual(['bc1qsegwit']);
  expect(screen.getByText('No activity yet')).toBeDefined();
});
