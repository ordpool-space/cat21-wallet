// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the hooks that keep a half-filled send form and take it up, the check of the stored wallet
 * Faked:  chrome.storage, the lock manager, the tab, the kind of window
 * Proves: the form is kept beside the wallet of its window only, and taken up for no other
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const ID = 'cat21:wallet-generation';
const FORM = { recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', amount: '1' };

const logError = vi.hoisted(() => vi.fn<(message: string) => void>());
const navigate = vi.hoisted(() => vi.fn<(to: string, options: object) => void>());
vi.mock('react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@shared/logger', () => ({ logger: { error: logError } }));
vi.mock('@shared/utils/get-active-tab', () => ({
  getActiveTab: () => Promise.resolve({ id: 7 }),
}));
vi.mock('@app/common/utils', () => ({ isPopupMode: () => true }));

let browser: ReturnType<typeof browserStorage>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  browser = browserStorage({ local: { [ID]: 'one' } });
  vi.stubGlobal('chrome', { storage: browser.chromeStorage });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openForm() {
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { useUpdatePersistedSendFormValues } = await import(
    './use-update-persisted-send-form-values'
  );
  await openStoredWallet();
  const view = renderHook(() => useUpdatePersistedSendFormValues());
  await act(() => Promise.resolve());
  return view;
}

it('is kept for the own wallet, and goes when the person leaves the form', async () => {
  const { result, unmount } = await openForm();
  act(() => result.current.onFormStateChange(FORM));
  await vi.waitFor(() =>
    expect(browser.session.all()).toEqual({
      'form-state-7': { walletId: 'one', form: FORM },
    })
  );
  unmount();
  await vi.waitFor(() => expect(browser.session.all()).toEqual({}));
  expect(logError).not.toHaveBeenCalled();
});

it('is not kept beside another wallet, and takes nothing from it', async () => {
  const { result, unmount } = await openForm();
  await browser.local.put({ [ID]: 'two' });
  const next = { 'form-state-7': { recipient: 'of the other wallet', amount: '2' } };
  await browser.session.put(next);
  act(() => result.current.onFormStateChange(FORM));
  await vi.waitFor(() => expect(logError).toHaveBeenCalledTimes(1));
  unmount();
  await vi.waitFor(() => expect(logError).toHaveBeenCalledTimes(2));
  expect(browser.session.all()).toEqual(next);
});

it.each([
  [
    'of the stored wallet is taken up',
    'one',
    [['send/btc', { state: { ...FORM, symbol: 'btc' } }]],
  ],
  ['of a wallet that is gone is not, though it stayed', 'gone', []],
  ['that names no wallet is not', undefined, []],
])('a form %s', async (_, walletId, expected) => {
  await browser.session.put({
    'form-state-7': { walletId, form: { ...FORM, symbol: 'btc' } },
  });
  const reads = vi.spyOn(browser.chromeStorage.local, 'get');
  const { useRestoreFormState } = await import('./use-restore-form-state');
  await act(() => Promise.resolve());
  renderHook(() => useRestoreFormState());
  if (walletId !== undefined) await vi.waitFor(() => expect(reads).toHaveBeenCalled());
  await act(() => new Promise(resolve => setTimeout(resolve)));
  expect(navigate.mock.calls).toEqual(expected);
});
