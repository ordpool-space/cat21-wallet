// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { BitcoinTx } from '@leather.io/models';

import { ActivityListLegacy } from './activity-list-legacy';
import type { TransactionListBitcoinTx } from './components/transaction-list/transaction-list.model';

/* The history on Home with the real queries. Only the bitcoin API and the addresses are given. */

const given = vi.hoisted(() => ({
  read: (_address: string) => Promise.reject<object[]>(new Error('not set')),
  reads: [''],
  taproot: 'bc1ptaproot',
}));
vi.mock('@app/query/bitcoin/clients/bitcoin-client', () => ({
  useBitcoinClient: () => ({
    networkName: 'mainnet',
    addressApi: {
      getTransactionsByAddress: (address: string) => (
        given.reads.push(address), given.read(address)
      ),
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
vi.mock('./components/transaction-list/transaction-list', () => ({
  TransactionList: ({ bitcoinTxs }: { bitcoinTxs: TransactionListBitcoinTx[] }) => (
    <p>Confirmed: {bitcoinTxs.map(({ transaction }) => transaction.txid).join()}</p>
  ),
}));
vi.mock('./components/pending-transaction-list/pending-transaction-list', () => ({
  PendingTransactionList: ({ bitcoinTxs }: { bitcoinTxs: BitcoinTx[] }) => (
    <p>Pending: {bitcoinTxs.map(({ txid }) => txid).join()}</p>
  ),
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
async function pass(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms + 1));
}

/** The text of the whole history. */
function shown() {
  return screen.getByTestId(ActivitySelectors.ActivityList).textContent;
}
const unavailable = 'Activity unavailableReason: Request failed with status code 503';
function fail() {
  return Promise.reject<object[]>(new Error('Request failed with status code 503'));
}
function never() {
  return new Promise<never>(() => undefined);
}
const paid = { txid: 'paid', status: { confirmed: true } };
const waiting = { txid: 'waiting', status: { confirmed: false } };

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  given.reads = [];
  given.taproot = 'bc1ptaproot';
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

it('goes on loading on a page drawn anew, and is empty only once it is read', async () => {
  const answer = Promise.withResolvers<object[]>();
  given.read = () => answer.promise;
  const { rerender } = render(screenOf('first'));
  await pass();
  expect(shown()).toBe('Loading');
  rerender(screenOf('next'));
  await pass();
  expect(given.reads).toHaveLength(4);
  expect(shown()).toBe('Loading');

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

it('says why it could not be read, also while it is read again and on the next page', async () => {
  given.read = fail;
  const { rerender } = render(screenOf('first'));
  await pass();
  expect(shown()).toBe(unavailable);

  given.read = never;
  await pass(10_000);
  expect(given.reads).toHaveLength(4);
  expect(shown()).toBe(unavailable);
  rerender(screenOf('next'));
  expect(shown()).toBe(unavailable);
  await pass();
  expect(shown()).toBe(unavailable);
});

it('names no address in the reason', async () => {
  given.read = address =>
    Promise.reject(new Error(`https://api.ordpool.space/api/address/${address}/txs: HTTP 503`));
  render(screenOf('first'));
  await pass();
  expect(shown()).toBe('Activity unavailableReason: https://api.ordpool.space: HTTP 503');
});

it('is empty, or the list, with the first answer after a failure', async () => {
  given.read = fail;
  render(screenOf('first'));
  await pass();
  given.read = () => Promise.resolve([]);
  await pass(10_000);
  expect(shown()).toBe('No activity yet');
  given.read = () => Promise.resolve([waiting, paid]);
  await pass(10_000);
  expect(shown()).toBe('Pending: waitingConfirmed: paid');
});

it('stays when a later read fails', async () => {
  given.read = () => Promise.resolve([waiting, paid]);
  const { rerender } = render(screenOf('first'));
  await pass();
  given.read = fail;
  await pass(10_000);
  expect(given.reads).toHaveLength(4);
  expect(shown()).toBe('Pending: waitingConfirmed: paid');
  rerender(screenOf('next'));
  await pass();
  expect(shown()).toBe('Pending: waitingConfirmed: paid');
});

it.each(['bc1qsegwit', 'bc1ptaproot'])(
  'keeps what the other address has, and says why, when %s could not be read',
  async failing => {
    given.read = address => (address === failing ? fail() : Promise.resolve([waiting, paid]));
    render(screenOf('first'));
    await pass();
    expect(shown()).toBe(`${unavailable}Pending: waitingConfirmed: paid`);
  }
);

it('says why the address was never read, not why a later read of the other one failed', async () => {
  given.read = address => (address === 'bc1qsegwit' ? Promise.resolve([paid]) : fail());
  render(screenOf('first'));
  await pass();
  given.read = address =>
    address === 'bc1qsegwit' ? Promise.reject(new Error('HTTP 500')) : fail();
  await pass(10_000);
  expect(given.reads).toHaveLength(4);
  expect(shown()).toBe(`${unavailable}Confirmed: paid`);
});

it('gives the reason it knows when one address is read again before its failure was shown', async () => {
  const taproot = Promise.withResolvers<object[]>();
  given.read = address => (address === 'bc1qsegwit' ? fail() : taproot.promise);
  render(screenOf('first'));
  // The first read of segwit has failed, and no screen was drawn since.
  await act(async () => {
    while (client.isFetching() === 2) await Promise.resolve();
    given.read = never;
    void client.refetchQueries();
    taproot.reject(new Error('HTTP 500'));
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(shown()).toBe('Activity unavailableReason: HTTP 500');
});

it('is not called empty when only one address was read, and has nothing', async () => {
  given.read = address => (address === 'bc1qsegwit' ? Promise.resolve([]) : fail());
  render(screenOf('first'));
  await pass();
  expect(shown()).toBe(unavailable);
});

it('is not called empty without a connection', async () => {
  onlineManager.setOnline(false);
  render(screenOf('first'));
  await pass();
  expect(given.reads).toHaveLength(0);
  expect(shown()).toBe('Activity unavailable');
});
