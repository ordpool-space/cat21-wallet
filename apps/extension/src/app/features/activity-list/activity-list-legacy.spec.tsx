// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityListLegacy } from './activity-list-legacy';

/* HACK -- Cat21: the activity tab of Home in the states of its two reads, one
   per address of the account. The queries are mocked at their boundary, as
   react-query results; the store and the lists are mocked as collaborators. */

const mocks = vi.hoisted(() => {
  const state: { reads: object[]; submitted: object[]; stacks: object[] } = {
    reads: [],
    submitted: [],
    stacks: [],
  };
  return state;
});
vi.mock('@app/query/bitcoin/address/transactions-by-address.query', () => ({
  useGetBitcoinTransactionsByAddressListQuery: () => mocks.reads,
}));
vi.mock('@app/query/bitcoin/address/transactions-by-address.hooks', () => ({
  useBitcoinPendingTransactions: () => [{}, {}],
}));
vi.mock('@app/query/sbtc/sbtc-deposits.query', () => ({
  useSbtcConfirmedDeposits: () => ({ isLoading: false, confirmedSbtcDeposits: [] }),
  useSbtcFailedDeposits: () => ({ isLoading: false, failedSbtcDeposits: [] }),
  useSbtcPendingDeposits: () => ({ isLoading: false, pendingSbtcDeposits: [] }),
}));
vi.mock('@app/query/stacks/mempool/mempool.hooks', () => ({
  useStacksPendingTransactions: () => ({
    query: { isLoading: false },
    transactions: mocks.stacks,
  }),
}));
vi.mock('@app/query/stacks/transactions/transactions-with-transfers.query', () => ({
  useGetAccountTransactionsWithTransfersQuery: () => ({ isLoading: false }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => ({
  useHasCurrentBitcoinAccount: () => true,
  useZeroIndexTaprootAddress: () => 'taproot',
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitIndexZeroPayer: () => ({ address: 'segwit' }),
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useCurrentStacksAccountAddress: () => '',
}));
vi.mock('@app/store/submitted-transactions/submitted-transactions.hooks', () => ({
  useUpdateSubmittedTransactions: () => () => undefined,
}));
vi.mock('@app/store/submitted-transactions/submitted-transactions.selectors', () => ({
  useSubmittedTransactions: () => mocks.submitted,
}));
vi.mock('./activity-list.utils', () => ({
  convertBitcoinTxsToListType: (txs: object[]) => txs,
  convertStacksTxsToListType: () => [],
  convertSbtcDepositToListType: () => [],
}));
vi.mock('./components/pending-transaction-list/pending-transaction-list', () => ({
  PendingTransactionList: () => null,
}));
vi.mock('./components/submitted-transaction-list/submitted-transaction-list', () => ({
  SubmittedTransactionList: () => <p>submitted</p>,
}));
vi.mock('./components/transaction-list/transaction-list', () => ({
  TransactionList: ({ bitcoinTxs }: { bitcoinTxs: { txid: string }[] }) => (
    <p data-testid="entries">{bitcoinTxs.map(({ txid }) => txid).join(' ')}</p>
  ),
}));

function read(...txids: string[]) {
  return {
    isLoading: false,
    isError: false,
    data: txids.map(txid => ({ txid })),
    refetch: vi.fn(),
  };
}
function failed(...txids: string[]) {
  return { ...read(...txids), isError: true };
}
function neverRead() {
  return { isLoading: false, isError: true, data: undefined, refetch: vi.fn() };
}

function waitsForNetwork() {
  return { ...neverRead(), isError: false, isPaused: true };
}
function disabled() {
  return { ...neverRead(), isError: false, isPaused: false };
}

function renderList(...reads: object[]) {
  mocks.reads = reads;
  render(
    <MemoryRouter>
      <ActivityListLegacy />
    </MemoryRouter>
  );
}
const notRead = 'Your activity could not be read.Try again';

beforeEach(() => {
  mocks.submitted = [];
});
afterEach(cleanup);

describe('the activity tab of Home', () => {
  it.each([
    ['both reads', () => [neverRead(), neverRead()], [1, 1]],
    ['the first read', () => [neverRead(), read()], [1, 0]],
    ['the second read', () => [read(), neverRead()], [0, 1]],
    ['a read that found no entry before', () => [failed(), read()], [1, 0]],
  ])('says that %s failed, and repeats what failed', (_name, make, calls) => {
    const reads = make();
    renderList(...reads);
    expect(screen.getByTestId('activity-not-read').textContent).toBe(notRead);
    expect(document.body.textContent).not.toContain('No activity yet');
    fireEvent.click(screen.getByTestId('activity-not-read-retry'));
    expect(reads.map(({ refetch }) => refetch.mock.calls.length)).toEqual(calls);
  });

  it('says so of a first read that waits for the network', () => {
    renderList(waitsForNetwork(), waitsForNetwork());
    expect(screen.getByTestId('activity-not-read').textContent).toBe(notRead);
    expect(document.body.textContent).not.toContain('No activity yet');
  });

  it('says that there is none only when a read answered', () => {
    renderList(disabled(), disabled());
    expect(document.body.textContent).not.toContain('No activity yet');
    expect(screen.queryByTestId('activity-not-read')).toBeNull();
    cleanup();
    renderList(read(), disabled());
    expect(document.body.textContent).toContain('No activity yet');
  });

  it('says so above the entries that were read', () => {
    renderList(read('a'), neverRead());
    expect(screen.getByTestId('activity-not-read').textContent).toBe(notRead);
    expect(screen.getByTestId('entries').textContent).toBe('a');
  });

  it('says so above a transaction the wallet just sent', () => {
    mocks.submitted = [{}];
    renderList(neverRead(), neverRead());
    expect(screen.getByTestId('activity-not-read').textContent).toBe(notRead);
    expect(document.body.textContent).toContain('submitted');
  });

  it('keeps the entries read before when a later read fails, with no notice', () => {
    renderList(failed('a'), read('b'));
    expect(screen.getByTestId('entries').textContent).toBe('a b');
    expect(screen.queryByTestId('activity-not-read')).toBeNull();
  });

  it('waits while a read runs', () => {
    renderList({ ...read(), isLoading: true, data: undefined }, neverRead());
    expect(screen.queryByTestId('activity-not-read')).toBeNull();
    expect(document.body.textContent).not.toContain('No activity yet');
  });

  it('says of an account with no activity that there is none', () => {
    renderList(read(), read());
    expect(document.body.textContent).toContain('No activity yet');
    expect(screen.queryByTestId('activity-not-read')).toBeNull();
  });
});
