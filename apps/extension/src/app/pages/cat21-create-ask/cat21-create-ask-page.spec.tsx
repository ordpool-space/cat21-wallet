// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { NoServerError } from '@leather.io/models';

import type {
  fetchCat21AskForCat,
  unlistCat21,
} from '@app/common/cat21-orderbook/cat21-orderbook-client';
import type { Cat21OrderbookError } from '@app/common/cat21-orderbook/cat21-orderbook.types';

import { Cat21CreateAskPage } from './cat21-create-ask-page';

/** What the sell form says about an ask that is there already, and after "Unlist". */

const client = vi.hoisted(() => ({
  fetchCat21AskForCat: vi.fn<typeof fetchCat21AskForCat>(),
  unlistCat21: vi.fn<typeof unlistCat21>(),
}));
const getSession = vi.hoisted(() => vi.fn());
vi.mock('@app/common/cat21-orderbook/cat21-orderbook-client', () => client);
vi.mock('@app/common/cat21-orderbook/cat21-session', () => ({
  getOrCreateCat21Session: getSession,
  clearCat21Session: vi.fn(),
}));
vi.mock('@app/common/cat21-orderbook/use-cat21-session-signer', () => {
  const signer = { ordinalsAddress: 'the-ordinals-address', signBip322: vi.fn() };
  return { useCat21SessionSigner: () => signer };
});
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => ({}) }));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useNativeSegwitAccountIndexAddressIndexZero: () => 'the-payment-address',
}));
vi.mock('../cat21-shared/cat-number-field', async original => ({
  ...(await original<typeof import('../cat21-shared/cat-number-field')>()),
  lookupCatIdByNumber: vi.fn(),
}));

function openForm() {
  render(
    <MemoryRouter
      initialEntries={[{ pathname: '/cat21-create-ask', state: { prefilledCatNumber: 42 } }]}
    >
      <Cat21CreateAskPage />
    </MemoryRouter>
  );
}

async function shownAfterUnlist() {
  openForm();
  fireEvent.click(await screen.findByTestId('cat21-unlist'));
  return (await screen.findByTestId('cat21-unlist-failed')).textContent;
}

beforeEach(() => {
  client.fetchCat21AskForCat.mockResolvedValue({
    ok: true,
    value: { askSats: 21_000, payTo: 'the-payment-address' },
  });
  getSession.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it.each<Cat21OrderbookError>([
  { code: 'network-error', detail: 'Network Error' },
  { code: 'rejected', detail: 'http-502' },
])('says that the ask may be down when no answer came: $code $detail', async error => {
  client.unlistCat21.mockResolvedValue({ ok: false, error });
  expect(await shownAfterUnlist()).toBe(
    'Your ask may be down, but no answer came back. Check the orderbook before you try again.'
  );
});

it.each<Cat21OrderbookError>([
  { code: 'rate-limited' },
  { code: 'rejected', detail: 'Ask not found' },
  { code: 'network-error', detail: new NoServerError('orderbook', 'signet').message },
])('says that the ask was not taken down when it was refused: $code $detail', async error => {
  client.unlistCat21.mockResolvedValue({ ok: false, error });
  expect(await shownAfterUnlist()).toBe("Couldn't take the ask down.");
});

it('says that the ask was not taken down when no session was signed', async () => {
  getSession.mockRejectedValue(new Error('no key'));
  expect(await shownAfterUnlist()).toBe("Couldn't take the ask down.");
  expect(client.unlistCat21).not.toHaveBeenCalled();
});

it('says that the ask is removed when the orderbook took it down', async () => {
  client.unlistCat21.mockResolvedValue({ ok: true, value: undefined });
  openForm();
  fireEvent.click(await screen.findByTestId('cat21-unlist'));
  expect((await screen.findByTestId('cat21-unlisted')).textContent).toBe('Ask removed.');
});

it('says so when it could not read whether the cat is listed', async () => {
  client.fetchCat21AskForCat.mockResolvedValue({ ok: false, error: { code: 'network-error' } });
  openForm();
  expect((await screen.findByTestId('cat21-listing-unread')).textContent).toBe(
    "Couldn't check whether this cat is already listed."
  );
});
