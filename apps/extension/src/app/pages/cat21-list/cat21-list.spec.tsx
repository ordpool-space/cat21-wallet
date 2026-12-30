// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import capturedAnswer from '../../../../../../packages/services/src/infrastructure/api/cat21-ord/__fixtures__/address-with-cats.json';
import { Cat21List } from './cat21-list';

/** The states of the list of cats, which the page and the home tab show. */

const ordinalsAddress = 'the ordinals address';
const paymentAddress = 'the payment address';
const catId = 'ab'.repeat(32);
const otherCatId = 'cd'.repeat(32);
const emptyText = 'No cats in this account yet.';

const mocks = vi.hoisted(() => ({
  network: 'mainnet',
  taproot: true,
  account: 0,
  idsAt: vi.fn<(client: unknown, address: string) => Promise<string[]>>(),
  catById: vi.fn<(client: unknown, catId: string) => Promise<{ number: number }>>(),
}));
/** The first account has the bare name, another one its number behind it. */
function addressOf(name: string) {
  return mocks.account === 0 ? name : `${name} of account ${mocks.account}`;
}
vi.mock('@leather.io/services', () => ({ getCat21OrdApiClient: () => ({}) }));
vi.mock('@shared/cat21/cat21-ord-cats', () => ({
  catThumbnailSrc: () => '',
  fetchCatIdsAtAddress: mocks.idsAt,
  fetchCatById: mocks.catById,
}));
vi.mock('@app/common/made-for', () => ({ useMadeFor: () => ({}) }));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => ({}) }));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useNativeSegwitAccountIndexAddressIndexZero: () => addressOf('the payment address'),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootPayer: () =>
    mocks.taproot ? () => ({ payment: { address: addressOf('the ordinals address') } }) : undefined,
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: mocks.network } } }),
}));

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function page() {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Cat21List emptyText={emptyText} />
        </MemoryRouter>
      </QueryClientProvider>
    );
  }
  const { rerender } = render(page());
  return {
    client,
    switchAccount(account: number) {
      mocks.account = account;
      rerender(page());
    },
  };
}
function textOf(part: string, id = catId) {
  return screen.getByTestId(`cat21-list-${part}-${id}`).textContent;
}
function buttonStates() {
  return ['Send', 'List for sale'].map(name =>
    screen.getByRole('button', { name }).hasAttribute('disabled')
  );
}
function askedAddresses() {
  return mocks.idsAt.mock.calls.map(([, address]) => address);
}

describe(Cat21List, () => {
  beforeEach(() => {
    mocks.network = 'mainnet';
    mocks.taproot = true;
    mocks.account = 0;
    mocks.catById.mockReset().mockResolvedValue({ number: 7 });
    mocks.idsAt.mockReset().mockResolvedValue([]);
  });
  afterEach(cleanup);

  it.each(['mainnet', 'regtest'])('lists the cats of both addresses on %s', async network => {
    mocks.network = network;
    mocks.idsAt.mockImplementation((_, address) =>
      Promise.resolve(address === ordinalsAddress ? [catId] : [])
    );
    show();
    const name = await screen.findByTestId(`cat21-list-cat-name-${catId}`);
    await vi.waitFor(() => expect(name.textContent).toBe('Cat\u00a0#7'));
    expect(askedAddresses()).toEqual([ordinalsAddress, paymentAddress]);
  });

  // ord.cat21.space's answer to GET /address/bc1p85ra9kv6a48yvk4mq4hx08wxk6t32tdjw9ylahergexkymsc3uwsdrx6sh,
  // in the repo since 2026-07-20. The schema and the reading are the wallet's own.
  it('lists exactly the cats that a captured answer of cat21-ord names, in its order', async () => {
    const { ordAddressCat21sSchema } =
      await vi.importActual<typeof import('@leather.io/services')>('@leather.io/services');
    const { fetchCatIdsAtAddress } = await vi.importActual<
      typeof import('@shared/cat21/cat21-ord-cats')
    >('@shared/cat21/cat21-ord-cats');
    const client = {
      fetchAddressCat21s: () => Promise.resolve(ordAddressCat21sSchema.parse(capturedAnswer)),
    };
    mocks.idsAt.mockImplementation((_, address) =>
      address === ordinalsAddress ? fetchCatIdsAtAddress(client, address) : Promise.resolve([])
    );
    show();
    const cards = await screen.findAllByTestId(/^cat21-list-card-/);
    expect(cards.map(card => card.dataset.testid)).toEqual(
      capturedAnswer.cats.map(key => `cat21-list-card-${key.slice(0, 64)}`)
    );
  });

  it.each(['testnet3', 'testnet4', 'signet'])('asks for nothing on %s and says why', network => {
    mocks.network = network;
    show();
    expect(screen.getByTestId('cat21-list-no-network').textContent).toBe(
      'Cats are not listed on this network.'
    );
    expect(screen.queryByTestId('cat21-list-empty')).toBeNull();
    expect(askedAddresses()).toEqual([]);
  });

  it.each([ordinalsAddress, paymentAddress])(
    'waits for the other address when %s has answered, then says that there are no cats',
    async answered => {
      const other = Promise.withResolvers<string[]>();
      mocks.idsAt.mockImplementation((_, address) =>
        address === answered ? Promise.resolve([]) : other.promise
      );
      const { client } = show();
      await vi.waitFor(() =>
        expect(client.getQueryData(['cat21-ord-address-cat21s', 'mainnet', answered])).toEqual([])
      );
      // The answer is on the screen as well.
      await act(() => new Promise(resolve => setTimeout(resolve)));
      expect(screen.queryByTestId('cat21-list-empty')).toBeNull();
      expect(screen.getByTestId('cat21-list-loading')).toBeTruthy();
      other.resolve([]);
      expect((await screen.findByTestId('cat21-list-empty')).textContent).toBe(emptyText);
    }
  );

  it.each([ordinalsAddress, paymentAddress])(
    'shows an error, and no empty list, when %s is not read, and reads again',
    async failing => {
      mocks.idsAt.mockImplementation((_, address) =>
        address === failing ? Promise.reject(new Error('busy')) : Promise.resolve([])
      );
      show();
      expect((await screen.findByTestId('cat21-list-error')).textContent).toContain(
        'Could not reach cat21-ord. Try again.'
      );
      expect(screen.queryByTestId('cat21-list-empty')).toBeNull();
      mocks.idsAt.mockResolvedValue([]);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByTestId('cat21-list-empty')).toBeTruthy();
    }
  );

  it('reads the payment address alone for an account without an ordinals address', async () => {
    mocks.taproot = false;
    show();
    expect(await screen.findByTestId('cat21-list-empty')).toBeTruthy();
    expect(askedAddresses()).toEqual([paymentAddress]);
  });

  it('names no number and offers no action until the record of the cat is read', async () => {
    const record = Promise.withResolvers<{ number: number }>();
    mocks.catById.mockReturnValue(record.promise);
    mocks.idsAt.mockImplementation((_, address) =>
      Promise.resolve(address === ordinalsAddress ? [catId] : [])
    );
    show();
    await screen.findByTestId(`cat21-list-card-${catId}`);
    expect(textOf('cat-name')).toBe('Cat');
    expect(buttonStates()).toEqual([true, true]);
    expect(screen.queryByTestId(`cat21-list-cat-error-${catId}`)).toBeNull();
    record.resolve({ number: 7 });
    await vi.waitFor(() => expect(textOf('cat-name')).toBe('Cat\u00a0#7'));
    expect(buttonStates()).toEqual([false, false]);
  });

  it.each([
    [ordinalsAddress, 'This cat could not be loaded, so it can’t be sent or listed.', 2],
    [paymentAddress, 'This cat could not be loaded.', 0],
  ])('says that a cat at %s could not be loaded, and loads it again', async (at, text, actions) => {
    mocks.catById.mockRejectedValue(new Error('busy'));
    mocks.idsAt.mockImplementation((_, address) => Promise.resolve(address === at ? [catId] : []));
    show();
    await screen.findByTestId(`cat21-list-cat-error-${catId}`);
    expect(textOf('cat-error')).toBe(`${text}Retry`);
    expect(textOf('cat-name')).toBe('Cat');
    const buttons = screen
      .getAllByRole('button')
      .filter(({ textContent }) => textContent !== 'Retry');
    expect(buttons.map(button => button.hasAttribute('disabled'))).toEqual(
      Array.from({ length: actions }, () => true)
    );
    if (at === paymentAddress) {
      expect(textOf('payment-address')).toBe(
        'At your payment address: it can’t be sent or listed from here.'
      );
    }
    mocks.catById.mockResolvedValue({ number: 7 });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await vi.waitFor(() => expect(textOf('cat-name')).toBe('Cat\u00a0#7'));
    expect(screen.queryByTestId(`cat21-list-cat-error-${catId}`)).toBeNull();
  });

  it('shows no cat of the account before once another one is chosen', async () => {
    const other = Promise.withResolvers<string[]>();
    mocks.idsAt.mockImplementation((_, address) => {
      if (address === ordinalsAddress) return Promise.resolve([catId]);
      if (address === `${ordinalsAddress} of account 1`) return other.promise;
      return Promise.resolve([]);
    });
    const { switchAccount } = show();
    await screen.findByTestId(`cat21-list-card-${catId}`);
    switchAccount(1);
    expect(screen.queryByTestId(`cat21-list-card-${catId}`)).toBeNull();
    expect(screen.getByTestId('cat21-list-loading')).toBeTruthy();
    other.resolve([otherCatId]);
    await screen.findByTestId(`cat21-list-card-${otherCatId}`);
    expect(screen.queryByTestId(`cat21-list-card-${catId}`)).toBeNull();
  });
});
