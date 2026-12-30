// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the page, what it asks the service worker, the worker's writer of the list
 * Faked:  chrome.storage and the way to the worker
 * Proves: the page shows what is stored, and a site is gone from it only once it is disconnected
 */
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CONNECTED_SITES_KEY, type ConnectedSite } from '@shared/connected-sites';
import { openStoredWallet } from '@shared/storage/wallet-of-window';

import { disconnectSite } from '@background/messaging/internal-methods/connect-site';

import { ConnectedSitesPage } from './connected-sites';

const browser = browserStorage({ local: { 'persist:root': storedRoot() } });

function site(origin: string, accountIndex = 0): ConnectedSite {
  const lastConnected = '2026-12-24T12:00:00.000Z';
  return { origin, fingerprint: 'aabbccdd', accountIndex, lastConnected };
}
const first = site('https://cat21.space');
const second = site('http://localhost:4200', 2);

beforeEach(async () => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  vi.stubGlobal('chrome', {
    storage: browser.chromeStorage,
    runtime: {
      sendMessage: ({ payload }: { payload: { walletId: string; origin: string } }) =>
        disconnectSite(payload.walletId, payload.origin),
    },
  });
  await openStoredWallet();
});
afterEach(() => {
  cleanup();
  browser.local.before.clear();
  vi.unstubAllGlobals();
});

async function openPage(sites: unknown) {
  await browser.local.put({ [CONNECTED_SITES_KEY]: sites });
  render(
    <MemoryRouter>
      <ConnectedSitesPage />
    </MemoryRouter>
  );
  await waitFor(() =>
    expect(screen.queryByText('No site is connected.') ?? rows()[0]).toBeTruthy()
  );
}
function rows() {
  return screen.queryAllByTestId('connected-site');
}
function textsOf(row: HTMLElement) {
  return [...row.children].map(({ textContent }) => textContent);
}
function disconnect(row: HTMLElement) {
  fireEvent.click(within(row).getByRole('button', { name: 'Disconnect' }));
}

it('lists each site with its account and the day it last connected', async () => {
  await openPage([first, second]);
  expect(screen.getByRole('heading').textContent).toBe('Connected sites');
  expect(rows().map(textsOf)).toEqual([
    ['https://cat21.space', 'Account 1', 'Last connected 24 Dec 2026', 'Disconnect'],
    ['http://localhost:4200', 'Account 3', 'Last connected 24 Dec 2026', 'Disconnect'],
  ]);
  expect(screen.queryByText('No site is connected.')).toBeNull();
});

it.each([
  ['the list is empty', []],
  ['the list cannot be read', 'corrupt'],
])('says that no site is connected when %s', async (_, sites) => {
  await openPage(sites);
  expect(rows()).toEqual([]);
  expect(screen.getByText('No site is connected.')).toBeTruthy();
});

it('disconnects the site of the row', async () => {
  await openPage([first, second]);
  disconnect(rows()[0]);
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(textsOf(rows()[0])[0]).toBe('http://localhost:4200');
  expect(browser.local.all()[CONNECTED_SITES_KEY]).toEqual([second]);
});

it('says so when the site is still connected, and can be asked again', async () => {
  await openPage([first, second]);
  browser.local.before.set('set', () => Promise.reject(new Error('IO error')));
  disconnect(rows()[0]);
  const notice = await screen.findByText('This site is still connected. Try again.');
  expect(rows()[0].contains(notice)).toBe(true);
  expect(rows()).toHaveLength(2);

  browser.local.before.clear();
  disconnect(rows()[0]);
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(screen.queryByText('This site is still connected. Try again.')).toBeNull();
});

it('follows what is stored', async () => {
  await openPage([]);
  await act(() => browser.local.put({ [CONNECTED_SITES_KEY]: [second] }));
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(screen.queryByText('No site is connected.')).toBeNull();
});
