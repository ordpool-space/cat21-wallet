// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { Cat21ListPage } from './cat21-list-page';

/** "My cats" shows the cats of the network the wallet is on, also after a change of it. */

const mocks = vi.hoisted(() => ({
  network: 'mainnet',
  fetchAddressCat21s: vi.fn(),
  fetchCat21: vi.fn(),
}));

vi.mock('@leather.io/services', async original => ({
  ...(await original<object>()),
  getCat21OrdApiClient: () => ({
    fetchAddressCat21s: mocks.fetchAddressCat21s,
    fetchCat21: mocks.fetchCat21,
  }),
}));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => ({}) }));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useNativeSegwitAccountIndexAddressIndexZero: () => 'the-payment-address',
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootPayer: () => undefined,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { bitcoinNetwork: mocks.network } } }),
}));

afterEach(cleanup);

it('reads both the list and each cat anew on another network', async () => {
  const catId = 'ab'.repeat(32);
  // The same cat id on both networks, so each of the two reads shows on its own.
  mocks.fetchAddressCat21s.mockResolvedValue({ cats: [`${catId}i0`] });
  mocks.fetchCat21.mockRejectedValue(new Error('no answer'));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function page() {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Cat21ListPage />
        </MemoryRouter>
      </QueryClientProvider>
    );
  }

  const { rerender } = render(page());
  await screen.findByTestId(`cat21-list-card-${catId}`);
  await waitFor(() => expect(mocks.fetchCat21).toHaveBeenCalledTimes(1));
  expect(mocks.fetchAddressCat21s).toHaveBeenCalledTimes(1);

  mocks.network = 'testnet4';
  rerender(page());
  await waitFor(() => expect(mocks.fetchAddressCat21s).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(mocks.fetchCat21).toHaveBeenCalledTimes(2));
  expect(
    client
      .getQueryCache()
      .getAll()
      .map(({ queryKey }) => queryKey)
  ).toEqual(
    expect.arrayContaining([
      ['cat21-ord-address-cat21s', 'mainnet', 'the-payment-address'],
      ['cat21-ord-address-cat21s', 'testnet4', 'the-payment-address'],
      ['cat21-ord-cat', 'mainnet', catId],
      ['cat21-ord-cat', 'testnet4', catId],
    ])
  );
});
