// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter, Route, Routes } from 'react-router';

import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BitcoinTokenDetails } from './bitcoin-token-details';

/* The page of bitcoin while its coins could not be read. The states of its balances are given;
   the reads that "Try again" repeats are real queries under the key head of a balance. */

type Balance = { state: 'success' } | { state: 'error'; errorMessage: string };
const given = vi.hoisted((): { segwit: Balance; taproot: Balance; calls: string[] } => ({
  segwit: { state: 'success' },
  taproot: { state: 'success' },
  calls: [],
}));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useNativeSegwitBtcAccountBalance: () => given.segwit,
  useTaprootBtcAccountBalance: () => given.taproot,
}));
vi.mock('@app/query/bitcoin/address-scan', () => ({
  forgetAddressScanFrontiers: () => given.calls.push('full scan'),
}));
vi.mock('./hooks/use-token-market-info', () => ({ useTokenMarketInfo: () => ({}) }));
vi.mock('@app/query/activity/activity.query', () => ({ useActivityByAsset: () => ({}) }));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({}) }));
vi.mock('./bitcoin-token-details.layout', () => ({ BitcoinTokenDetailsLayout: () => null }));
vi.mock('./components/token-details-header', () => ({ TokenDetailsHeader: () => null }));
vi.mock('./token-details-loading', () => ({ TokenDetailsLoading: () => <p>Loading</p> }));

const accountId = { fingerprint: 'f', accountIndex: 0 };
function BitcoinPage() {
  useQuery({
    queryKey: ['btc-balances-service--get-btc-account-balance-without-quote'],
    queryFn: () => given.calls.push('balance'),
    staleTime: Infinity,
  });
  return <BitcoinTokenDetails accountId={accountId} account={{ id: accountId }} />;
}
async function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/', '/bitcoin']}>
        <Routes>
          <Route path="/" element={<p>Home</p>} />
          <Route path="/bitcoin" element={<BitcoinPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  await act(() => Promise.resolve());
  given.calls = [];
}
function textOf(part: string) {
  return screen.getByTestId(`token-details-balance-${part}`).textContent;
}
const failed: Balance = { state: 'error', errorMessage: 'utxos: HTTP 503' };

beforeEach(() => {
  given.segwit = failed;
  given.taproot = failed;
});
afterEach(cleanup);

describe('the page of bitcoin, whose coins could not be read', () => {
  it.each(['segwit', 'taproot'] as const)('says why when only %s failed', async type => {
    given.segwit = { state: 'success' };
    given.taproot = { state: 'success' };
    given[type] = failed;
    await open();
    expect(textOf('unknown')).toBe('Balance unknown');
    expect(textOf('reason')).toBe('Reason: utxos: HTTP 503');
  });

  it('reads them again from a full scan with one press', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(() => Promise.resolve());
    expect(given.calls).toEqual(['full scan', 'balance']);
  });

  it('goes back to the page before', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(screen.getByText('Home')).toBeDefined();
  });
});
