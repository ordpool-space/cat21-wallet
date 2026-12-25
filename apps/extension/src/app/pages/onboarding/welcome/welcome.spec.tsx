// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the welcome page with its buttons, the look at the stored wallet
 * Faked:  chrome.storage, the lock manager, the key actions, the way to the next page
 * Proves: no button of the page removes a stored wallet or goes on beside one
 */
import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

import { phraseOnScreen } from '@app/common/phrase-on-screen';

import { WelcomePage } from './welcome';
import type { WelcomeLayout } from './welcome.layout';

const wallet = { softwareKeys: { ids: ['a'], entities: { a: {} } } };

const mocks = vi.hoisted(() => ({
  signOut: vi.fn<() => Promise<void>>(),
  generateWalletKey: vi.fn<() => void>(),
  navigate: vi.fn<(to: string) => void>(),
  reload: vi.fn<() => void>(),
  secretKey: { current: '' },
}));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useActiveWalletSecretKey: () => mocks.secretKey.current || null,
}));
vi.mock('react-router', async importOriginal => ({
  ...(await importOriginal<object>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@app/common/reload-window', () => ({ reloadWindow: mocks.reload }));
vi.mock('@app/common/hooks/auth/use-onboarding-state', () => ({ useOnboardingState: () => ({}) }));
vi.mock('@app/common/hooks/use-key-actions', () => ({
  useKeyActions: () => ({ signOut: mocks.signOut, generateWalletKey: mocks.generateWalletKey }),
}));
vi.mock('@app/common/utils', () => ({
  doesBrowserSupportWebUsbApi: () => true,
  isPopupMode: () => false,
  whenPageMode: (steps: { full(): unknown }) => () => steps.full(),
}));

// The page has the step of the Ledger, and its layout shows no button for it.
vi.mock('./welcome.layout', async importOriginal => {
  const { WelcomeLayout: Layout } = await importOriginal<{ WelcomeLayout: typeof WelcomeLayout }>();
  return {
    WelcomeLayout: (props: Parameters<typeof WelcomeLayout>[0]) => (
      <>
        <Layout {...props} />
        <button onClick={props.onSelectConnectLedger}>Use Ledger</button>
      </>
    ),
  };
});

let browser: ReturnType<typeof browserStorage>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.secretKey.current = '';
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function press(name: string, local: Record<string, unknown>, isReadable = true) {
  browser = browserStorage({ local });
  if (!isReadable) browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  render(<WelcomePage />, { wrapper: MemoryRouter });
  fireEvent.click(screen.getByRole('button', { name }));
  await waitFor(() =>
    expect(mocks.navigate.mock.calls.length > 0 || screen.queryByRole('alert') !== null).toBe(true)
  );
}

const buttons = [
  ['Create new wallet', RouteUrls.BackUpSecretKey],
  ['Use Ledger', `${RouteUrls.Onboarding}/${RouteUrls.ConnectLedgerStart}`],
] as const;

it.each(buttons)('"%s" goes on when no wallet is stored', async (name, next) => {
  await press(name, {});
  expect(mocks.navigate).toHaveBeenCalledWith(next);
  expect(mocks.signOut).not.toHaveBeenCalled();
});

it.each(buttons)('"%s" leaves a stored wallet and offers to open it', async name => {
  const local = { 'persist:root': wallet, 'cat21:wallet-generation': 'one' };
  await press(name, local);
  expect(screen.getByRole('alert').textContent).toContain(
    'A wallet is already stored in this browser.'
  );
  expect(browser.local.all()).toEqual(local);
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.signOut).not.toHaveBeenCalled();
  expect(mocks.generateWalletKey).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
  expect(mocks.reload).toHaveBeenCalledTimes(1);
});

it.each(buttons)('"%s" stops when the storage cannot be read', async name => {
  await press(name, {}, false);
  expect(screen.getByRole('alert').textContent).toContain(
    'The wallet could not read what is stored in this browser, so nothing was changed. Try again. If this message stays, close the browser completely and open it again. Do not remove the extension: that would delete a wallet stored here.'
  );
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.generateWalletKey).not.toHaveBeenCalled();
});

it('shows a Secret Key that is stored nowhere when the storage cannot be read', async () => {
  mocks.secretKey.current = 'legal winner thank';
  await press('Create new wallet', {}, false);
  expect(screen.getByRole('alert').textContent).toContain(
    'The wallet could not read what is stored in this browser, so nothing was changed. Before you close this window, make sure you have your Secret Key written down. Then try again.'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show key' }));
  for (const word of ['legal', 'winner', 'thank']) expect(screen.getByText(word)).toBeTruthy();
  expect(phraseOnScreen()).toBe('unsaved');
  expect(mocks.generateWalletKey).not.toHaveBeenCalled();
});
