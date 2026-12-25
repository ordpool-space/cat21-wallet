// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { openStoredWallet } from '@shared/storage/wallet-of-window';

import { StorageRefusesNotice } from './storage-refuses-notice';

const root = { wallets: { ids: ['a'], entities: { a: { type: 'software' } } } };

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('stands there while the storage takes no write, and goes once it does', async () => {
  const browser = browserStorage({ local: { 'persist:root': root } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
  await openStoredWallet();
  render(<StorageRefusesNotice />);
  const text =
    'The wallet cannot save to its storage right now. You can see your balance and your Secret Key, but you cannot sign or send. Restart the browser. If this message stays, write down your Secret Key and keep it safe. Do not remove or reset the wallet.';
  expect(screen.getByRole('alert').textContent).toBe(text);
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(screen.getByRole('alert').textContent).toBe(text);
  browser.local.before.delete('set');
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(browser.local.all()['cat21:wallet-generation']).toEqual(expect.any(String));
});

it('goes once another wallet is stored', async () => {
  vi.resetModules();
  const wallet = await import('@shared/storage/wallet-of-window');
  const page = await import('./storage-refuses-notice');
  const browser = browserStorage({ local: { 'persist:root': root } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
  await wallet.openStoredWallet();
  render(<page.StorageRefusesNotice />);
  expect(screen.getByRole('alert')).toBeTruthy();
  await act(() =>
    browser.local.put({ 'persist:root': root, 'cat21:wallet-generation': 'another' })
  );
  expect(wallet.oldWindow()).toBe('changed');
  expect(screen.queryByRole('alert')).toBeNull();
});
