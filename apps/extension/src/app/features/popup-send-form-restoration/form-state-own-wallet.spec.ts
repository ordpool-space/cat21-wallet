// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the hooks that keep a half-filled send form and take it up, the check of the stored wallet
 * Faked:  chrome.storage, the lock manager, the tab, the kind of window, the account and the
 *         network in use, whether the stored state is loaded
 * Proves: the form is kept beside the wallet of its window only, and taken up for no other
 *         wallet, account or network
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { withNothingBeside } from '@tests/unit/nothing-beside';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { walletIdOf } from '@shared/storage/wallet-of-window';

const ROOT = 'persist:root';
const another = storedRoot({ wallet: 'two' });
const WALLET_ID = walletIdOf(storedRoot()) ?? '';
const FORM = { recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', amount: '1' };

const inUse = vi.hoisted(() => ({
  account: { fingerprint: 'deadbeef', accountIndex: 0 },
  network: { id: 'mainnet' },
  hasLoaded: true,
}));
vi.mock('@app/store', () => ({ useHasStateRehydrated: () => inUse.hasLoaded }));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => inUse.account }));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => inUse.network,
}));
const FILLED_IN_FOR = '["deadbeef",0,"mainnet"]';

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
  inUse.account = { fingerprint: 'deadbeef', accountIndex: 0 };
  inUse.network = { id: 'mainnet' };
  inUse.hasLoaded = true;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  browser = browserStorage({ local: { [ROOT]: storedRoot() } });
  vi.stubGlobal('chrome', { storage: browser.chromeStorage });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function whileShown() {
  return undefined;
}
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
      'form-state-7': { walletId: WALLET_ID, filledInFor: FILLED_IN_FOR, form: FORM },
    })
  );
  unmount();
  await vi.waitFor(() => expect(browser.session.all()).toEqual({}));
  expect(logError).not.toHaveBeenCalled();
});

it('is not kept beside another wallet, and takes nothing from it', async () => {
  const { result, unmount } = await openForm();
  await browser.local.put({ [ROOT]: another });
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
    WALLET_ID,
    [['send/btc', { state: { ...FORM, symbol: 'btc' } }]],
  ],
  ['of a wallet that is gone is not, though it stayed', 'gone', []],
  ['that names no wallet is not', undefined, []],
])('a form %s', async (_, walletId, expected) => {
  await browser.session.put({
    'form-state-7': { walletId, filledInFor: FILLED_IN_FOR, form: { ...FORM, symbol: 'btc' } },
  });
  await openPopup();
  expect(navigate.mock.calls).toEqual(expected);
  // What is not taken up goes.
  expect(Object.keys(browser.session.all())).toHaveLength(expected.length);
});

const FULL_FORM = { ...FORM, symbol: 'btc' };
/** The person fills in a form and closes the popup, which leaves it in the session. */
async function leaveForm() {
  const { result, rerender } = await openForm();
  act(() => result.current.onFormStateChange(FULL_FORM));
  await vi.waitFor(() => expect(browser.session.all()).toHaveProperty('form-state-7'));
  return { result, rerender };
}
/** A popup opens over the same tab. */
async function openPopup() {
  vi.resetModules();
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  await openStoredWallet();
  return drawPopup();
}
async function drawPopup() {
  const { useRestoreFormState } = await import('./use-restore-form-state');
  await act(() => Promise.resolve());
  const view = renderHook(() => useRestoreFormState());
  await settled();
  return view;
}
function settled() {
  return act(() => new Promise(resolve => setTimeout(resolve)));
}

it('a form comes back for the same wallet, account and network', async () => {
  await leaveForm();
  await openPopup();
  expect(navigate.mock.calls).toEqual([['send/btc', { state: FULL_FORM }]]);
  expect(browser.session.all()).toHaveProperty('form-state-7');
});

it('is compared only once the stored state is loaded', async () => {
  await leaveForm();
  const { account } = inUse;
  // What the state holds before it is loaded.
  inUse.account = { fingerprint: 'default', accountIndex: 0 };
  inUse.hasLoaded = false;
  const { rerender } = await openPopup();
  expect(navigate).not.toHaveBeenCalled();
  expect(browser.session.all()).toHaveProperty('form-state-7');
  Object.assign(inUse, { account, hasLoaded: true });
  rerender();
  await settled();
  expect(navigate.mock.calls).toEqual([['send/btc', { state: FULL_FORM }]]);
});

it('an old window neither takes up nor removes the form of the next wallet', async () => {
  await leaveForm();
  const next = {
    'form-state-7': { walletId: walletIdOf(another), filledInFor: FILLED_IN_FOR, form: FULL_FORM },
  };
  await browser.session.put(next);
  await browser.local.put({ [ROOT]: another });
  await drawPopup();
  expect(navigate).not.toHaveBeenCalled();
  expect(browser.session.all()).toEqual(next);
  expect(logError).toHaveBeenCalledWith('The kept form was not read', expect.anything());
});

const changes: [string, () => void][] = [
  ['account', () => void (inUse.account = { fingerprint: 'deadbeef', accountIndex: 1 })],
  ['key', () => void (inUse.account = { fingerprint: 'cafebabe', accountIndex: 0 })],
  ['network', () => void (inUse.network = { id: 'testnet4' })],
];

it.each(changes)('a form does not come back after a change of the %s', async (_, change) => {
  await leaveForm();
  const before = { account: inUse.account, network: inUse.network };
  change();
  await openPopup();
  expect(browser.session.all()).toEqual({});
  Object.assign(inUse, before);
  await openPopup();
  expect(navigate).not.toHaveBeenCalled();
});

it.each(changes)('an open form is kept no more once the %s changes', async (_, change) => {
  const { result, rerender } = await leaveForm();
  const before = { account: inUse.account, network: inUse.network };
  change();
  rerender();
  // The page hands over its values each time it is drawn.
  act(() => result.current.onFormStateChange(FULL_FORM));
  await vi.waitFor(() => expect(browser.session.all()).toEqual({}));
  Object.assign(inUse, before);
  rerender();
  act(() => result.current.onFormStateChange(FULL_FORM));
  await act(() => new Promise(resolve => setTimeout(resolve)));
  expect(browser.session.all()).toEqual({});
  expect(logError).not.toHaveBeenCalled();
});

it.each(['is removed', 'is replaced with another Secret Key'])(
  'a form does not come back once its wallet %s, for the same account and network',
  async how => {
    await leaveForm();
    // Of other tabs.
    await browser.session.put({ 'form-state-8': { walletId: WALLET_ID }, 'form-state-9': FORM });
    vi.resetModules();
    const wallet = withNothingBeside(await import('@shared/storage/wallet-of-window'));
    const { clearChromeStorage, goesWithWallet } = await import('@shared/storage/goes-with-wallet');
    if (how === 'is removed') await clearChromeStorage(WALLET_ID);
    await wallet.openStoredWallet();
    wallet.endStart('loaded');
    if (how === 'is removed')
      await wallet.createStoredWallet(another, whileShown, goesWithWallet.fresh);
    else
      await wallet.replaceStoredWallet(another, {
        replacedId: WALLET_ID,
        other: goesWithWallet,
        beforeWrite: whileShown,
      });
    expect(browser.session.all()).toEqual({});
    await openPopup();
    expect(navigate).not.toHaveBeenCalled();
  }
);
