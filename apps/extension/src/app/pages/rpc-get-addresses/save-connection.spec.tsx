// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the window of `getAddresses` with its hook, what it asks the service worker, the
 *         worker's writer of the list
 * Faked:  chrome.storage, the way to the worker and to the site, the keys of the account
 * Proves: a site gets its addresses only after its connection is stored
 */
import '@tests/unit/jsdom-bytes';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createRequestEncoder, getAddresses } from '@leather.io/rpc';

import { CONNECTED_SITES_KEY } from '@shared/connected-sites';
import { openStoredWallet } from '@shared/storage/wallet-of-window';

import { connectSite } from '@background/messaging/internal-methods/connect-site';

import { RpcGetAddresses } from './rpc-get-addresses';

const site = 'https://site.example';
const { params } = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('@app/common/initial-search-params', () => ({ initialSearchParams: params }));
const closeWindow = vi.hoisted(() => vi.fn());
vi.mock('@shared/utils', async original => ({ ...(await original<object>()), closeWindow }));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'aabbccdd', accountIndex: 1 }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({
    id: 'mainnet',
    name: 'Mainnet',
    chain: { bitcoin: { mode: 'mainnet', bitcoinUrl: 'https://main.example/api' } },
  }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitPayer: () => () => ({
    address: 'bc1q-of-the-account',
    publicKey: new Uint8Array(33),
    keyOrigin: "aabbccdd/84'/0'/1'/0/0",
  }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootPayer: () => undefined,
}));
vi.mock('@app/common/switch-account/use-switch-account-sheet-context', () => ({
  useSwitchAccountSheet: () => ({ toggleSwitchAccount: () => undefined }),
}));
vi.mock('@app/features/current-account/current-account-displayer', () => ({
  CurrentAccountDisplayer: () => null,
}));
vi.mock('@app/routes/hooks/use-on-tab-closed', () => ({ useOnOriginTabClose: () => undefined }));

const save = vi.fn(connectSite);
const browser = browserStorage({ local: { 'persist:root': storedRoot() } });
/** What the site heard, each with what was stored at that moment. */
const heard: { message: unknown; stored: unknown }[] = [];
function stored() {
  return browser.local.all()[CONNECTED_SITES_KEY];
}

beforeEach(async () => {
  heard.length = 0;
  save.mockClear();
  closeWindow.mockReset();
  const rpcRequest = createRequestEncoder(getAddresses.request).encode({
    jsonrpc: '2.0',
    id: '7',
    method: 'getAddresses',
  });
  Object.entries({ origin: site, tabId: '7', documentId: 'DOC-4F2A', rpcRequest }).forEach(
    ([name, value]) => params.set(name, value)
  );
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  vi.stubGlobal('chrome', {
    storage: browser.chromeStorage,
    runtime: {
      sendMessage: ({ payload }: { payload: { walletId: string; site: any } }) =>
        save(payload.walletId, payload.site),
    },
    tabs: {
      sendMessage: (_: number, message: unknown) =>
        Promise.resolve(void heard.push({ message, stored: stored() })),
    },
  });
  // jsdom has no layout, so nothing is ever resized.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = () => undefined;
      disconnect = () => undefined;
    }
  );
  await browser.chromeStorage.local.remove(CONNECTED_SITES_KEY);
  await openStoredWallet();
});
afterEach(() => {
  cleanup();
  browser.local.before.clear();
  vi.unstubAllGlobals();
});

async function confirm() {
  const button = screen.getByTestId<HTMLButtonElement>('get-addresses-approve-button');
  await waitFor(() => expect(button.disabled).toBe(false), { timeout: 5_000 });
  fireEvent.click(button);
  return button;
}
const connection = {
  origin: site,
  fingerprint: 'aabbccdd',
  accountIndex: 1,
  lastConnected: expect.any(String),
};
const addresses = expect.objectContaining({
  id: '7',
  result: { addresses: [expect.objectContaining({ address: 'bc1q-of-the-account' })] },
});

it('gives the site its addresses only after the connection is stored', async () => {
  render(<RpcGetAddresses />);
  await confirm();
  await waitFor(() => expect(closeWindow).toHaveBeenCalledTimes(1), { timeout: 10_000 });
  expect(heard).toEqual([{ message: addresses, stored: [connection] }]);
}, 20_000);

it('stores it once when "Confirm" is pressed again meanwhile', async () => {
  render(<RpcGetAddresses />);
  fireEvent.click(await confirm());
  await waitFor(() => expect(closeWindow).toHaveBeenCalled(), { timeout: 10_000 });
  expect(save).toHaveBeenCalledTimes(1);
  expect(heard).toHaveLength(1);
}, 20_000);

it('gives none when it is not stored, says so and can be confirmed again', async () => {
  render(<RpcGetAddresses />);
  browser.local.before.set('set', () => Promise.reject(new Error('IO error')));
  await confirm();
  const notice = await screen.findByTestId('not-saved');
  expect(notice.textContent).toBe('The connection could not be saved. Try again.');
  expect(heard).toEqual([]);
  expect(stored()).toBeUndefined();
  expect(closeWindow).not.toHaveBeenCalled();

  browser.local.before.clear();
  await confirm();
  await waitFor(() => expect(closeWindow).toHaveBeenCalledTimes(1), { timeout: 10_000 });
  expect(screen.queryByTestId('not-saved')).toBeNull();
  expect(heard).toEqual([{ message: addresses, stored: [connection] }]);
}, 20_000);
