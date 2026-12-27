// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the store with redux-persist, the storage driver, the migrations, the restore of the
 *         session, the page in front of every route, the sheet to sign out, the removal
 * Faked:  chrome.storage, the lock manager, the clock, the reload, the address monitor; a fault
 *         put into the last migration where a case asks for one
 * Proves: a window opens with the state it read, and without one it writes nothing
 */
import { Provider } from 'react-redux';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { browserDatabase } from '@tests/unit/browser-database';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { freshLimits } from '@tests/unit/fresh-limits';
import { withNothingBeside } from '@tests/unit/nothing-beside';
import { sendToRemovingWorker } from '@tests/unit/removing-worker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { copiedWalletOf } from '@shared/storage/wallet-copy';
import { walletIdOf } from '@shared/storage/wallet-of-window';

const ROOT = 'persist:root';
/** How long a window waits for each step of its start. */
const LIMIT_MS = 4_000;
const FINGERPRINT = '00000000';
const TEXT =
  'The wallet could not read what is stored in this browser, so it stopped and deleted nothing. Reload to try again. If this message stays, close the browser completely and open it again. Do not remove the extension: that would delete a wallet stored here.';

type Migration = (state: unknown) => unknown;
const mocks = vi.hoisted(() => {
  const inPlace: { ofLastMigration: ((state: unknown, real: Migration) => unknown) | null } = {
    ofLastMigration: null,
  };
  return {
    inPlace,
    reload: vi.fn<() => void>(),
    logged: vi.fn<(...parts: unknown[]) => void>(),
  };
});
// Its web worker, which jsdom does not have. Nothing here asks for a password.
vi.mock('@shared/crypto/generate-encryption-key', () => ({
  deriveEncryptionKey: () => Promise.reject(new Error('no worker')),
}));
// The monitors load the signing libraries, which jsdom cannot run.
vi.mock('@background/monitors/address-monitor', () => ({
  forgetMonitoredAddresses: () => undefined,
}));
vi.mock('@app/common/reload-window', () => ({ reloadWindow: mocks.reload }));
vi.mock('@shared/logger', () => ({ logger: { info: vi.fn(), error: mocks.logged } }));
vi.mock('@shared/storage/migrations/migrate-2-3', async importOriginal => {
  const { migrateMultiWalletSupport: real } = await importOriginal<{
    migrateMultiWalletSupport: Migration;
  }>();
  return {
    migrateMultiWalletSupport: (state: unknown) =>
      mocks.inPlace.ofLastMigration ? mocks.inPlace.ofLastMigration(state, real) : real(state),
  };
});

const settings = { userSelectedTheme: 'dark', dismissedMessages: [] };
const today = {
  settings,
  softwareKeys: {
    ids: [FINGERPRINT],
    entities: {
      [FINGERPRINT]: { type: 'software', id: FINGERPRINT, encryptedSecretKey: 'stored key' },
    },
    salt: 'salt',
  },
  wallets: {
    ids: [FINGERPRINT],
    entities: { [FINGERPRINT]: { fingerprint: FINGERPRINT, type: 'software', name: 'Wallet 1' } },
  },
  active: { account: { fingerprint: FINGERPRINT, accountIndex: 0 } },
  _persist: { version: 3, rehydrated: true },
};
const keyOfBefore = {
  ids: ['default'],
  entities: {
    default: { type: 'software', id: 'default', salt: 'salt', encryptedSecretKey: 'stored key' },
  },
};
const before = {
  settings,
  softwareKeys: keyOfBefore,
  chains: { stx: { default: { highestAccountIndex: 0, currentAccountIndex: 0 } } },
  _persist: { version: 2, rehydrated: true },
};
const settingsOnlyBefore = { settings, _persist: { version: 2, rehydrated: true } };
const settingsOnly = { settings, _persist: { version: 3, rehydrated: true } };
/** The first layout: the state is text, and so is each of its slices. */
const firstLayout = JSON.stringify({
  settings: JSON.stringify(settings),
  keys: JSON.stringify(keyOfBefore),
  _persist: JSON.stringify({ version: 1, rehydrated: true }),
});

let browser: ReturnType<typeof browserStorage>;

function start(root?: unknown) {
  browser = browserStorage({
    local: root === undefined ? {} : { [ROOT]: root },
    session: { encryptionKey: 'key', walletUnlockId: `${walletIdOf(today)}:this unlock` },
  });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
}

function pass(ms: number) {
  return act(() => vi.advanceTimersByTimeAsync(ms));
}

async function openWindow() {
  cleanup();
  vi.resetModules();
  const { persistor, store } = await import('@app/store');
  const { StoredState } = await import('./stored-state');
  const { PersistGate } = await import('redux-persist/integration/react');
  const wallet = withNothingBeside(await import('@shared/storage/wallet-of-window'));
  const { restoreWalletSession } = await import('@app/store/session-restore');
  const { userAddsWallet } = await import('@leather.io/state/wallet');
  const { settingsSlice } = await import('@app/store/settings/settings.slice');
  const restored = vi.fn<() => void>();
  void restoreWalletSession().then(restored);
  render(
    <Provider store={store}>
      <StoredState>
        <PersistGate loading={<p>loading</p>} persistor={persistor}>
          <p>the first page</p>
        </PersistGate>
      </StoredState>
    </Provider>
  );
  await pass(0);
  return {
    store,
    persistor,
    wallet,
    restored,
    addLedger: () =>
      store.dispatch(
        userAddsWallet({
          wallet: { createdOn: null, fingerprint: 'deadbeef', type: 'ledger' },
          accountKeychains: [{ chain: 'bitcoin', descriptor: "[deadbeef/84'/0'/0']xpub" }],
        })
      ),
    changeSettings: () => store.dispatch(settingsSlice.actions.setUserSelectedTheme('light')),
  };
}
type Page = Awaited<ReturnType<typeof openWindow>>;

function stored() {
  return JSON.stringify([browser.local.all()[ROOT]]);
}

/** The page says so in place of every other, and nothing this window does is stored. */
async function expectStopped(page: Page, was: string) {
  expect(screen.getByRole('alert').textContent).toBe(TEXT);
  expect(screen.queryByText('the first page')).toBeNull();
  expect(screen.queryByText('loading')).toBeNull();
  expect(page.store.getState()._persist.rehydrated).toBe(false);
  expect(page.persistor.getState().bootstrapped).toBe(false);
  expect(page.restored).toHaveBeenCalledTimes(1);
  expect(page.store.getState().inMemoryKeys.keys).toEqual({});

  page.addLedger();
  page.changeSettings();
  await page.persistor.flush();
  for (const state of [today, settingsOnly, page.store.getState()]) {
    const refused = { refusal: 'unreadable' };
    await expect(page.wallet.writeOwnState(state)).rejects.toMatchObject(refused);
    await expect(
      page.wallet.createStoredWallet(state, whileShown, nothingBeside)
    ).rejects.toMatchObject(refused);
    const replacing = page.wallet.replaceStoredWallet(state, {
      replacedId: walletIdOf(today) ?? '',
      other: null,
      beforeWrite: whileShown,
    });
    await expect(replacing).rejects.toMatchObject(refused);
  }
  expect(stored()).toBe(was);
}

function whileShown() {
  return undefined;
}

/** What begins anew with a wallet has specs of its own (`agent-limits.new-wallet.spec.ts`). */
function nothingBeside() {
  return {};
}
function expectOpen(page: Page) {
  expect(screen.getByText('the first page')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(page.store.getState()._persist.rehydrated).toBe(true);
  expect(page.wallet.stateAtStart()).toBe('loaded');
}
function expectWallet(page: Page) {
  expectOpen(page);
  const { softwareKeys, wallets } = page.store.getState();
  expect(wallets.ids).toEqual([FINGERPRINT]);
  expect(softwareKeys.entities[FINGERPRINT]).toMatchObject({ encryptedSecretKey: 'stored key' });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  mocks.inPlace.ofLastMigration = null;
  localStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  Object.assign(window, {
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a state that is not read', () => {
  it.each([
    ['a wallet', today],
    ['settings only', settingsOnly],
  ])('in time stops the window, and a late answer changes nothing: %s', async (_name, root) => {
    start(root);
    const was = stored();
    const answer = Promise.withResolvers<void>();
    browser.local.before.set('get', () => answer.promise);
    const page = await openWindow();
    await pass(LIMIT_MS - 1);
    expect(screen.getByText('loading')).toBeTruthy();
    await pass(1);
    expect(screen.getByRole('alert').textContent).toBe(TEXT);
    // Longer than any limit redux-persist has of its own.
    await pass(60_000);
    answer.resolve();
    browser.local.before.clear();
    await pass(0);
    await expectStopped(page, was);

    const next = await openWindow();
    expectOpen(next);
    expect(next.store.getState().settings.userSelectedTheme).toBe('dark');
  });

  it('for an error stops the window at once, and the next start loads the wallet', async () => {
    start(today);
    const was = stored();
    browser.local.before.set('get', () => Promise.reject(new Error('IO error of "stored key"')));
    const page = await openWindow();
    browser.local.before.clear();
    await expectStopped(page, was);
    // The kind of the error alone: its message can quote what is stored.
    expect(mocks.logged.mock.calls[0]).toEqual([
      'The stored state was not taken over',
      { error: 'unreadable' },
    ]);
    expect(JSON.stringify(mocks.logged.mock.calls)).not.toContain('stored key');
    expectWallet(await openWindow());
  });

  it('but looks like nothing to redux-persist stops the window', async () => {
    start('');
    const was = stored();
    await expectStopped(await openWindow(), was);
  });
});

describe('a wallet that comes back from its copy', () => {
  beforeEach(() => {
    vi.doMock('@shared/storage/second-copy-switch', () => ({ hasSecondCopy: true }));
  });
  afterEach(() => {
    vi.doUnmock('@shared/storage/second-copy-switch');
  });

  it('is in the store with its key, its name and its first account', async () => {
    start(settingsOnly);
    const copy = { version: 1, wallet: copiedWalletOf(today), gone: [] };
    vi.stubGlobal('indexedDB', browserDatabase({ wallet: copy }).indexedDB);
    const page = await openWindow();
    // The copy is read in turns of its own.
    await vi.waitFor(() => expect(page.wallet.stateAtStart()).toBe('loaded'));
    await pass(0);
    expectWallet(page);
    const { active, wallets, chains } = page.store.getState();
    expect(wallets.entities[FINGERPRINT]).toMatchObject({ type: 'software', name: 'Wallet 1' });
    expect(active.account).toEqual({ fingerprint: FINGERPRINT, accountIndex: 0 });
    expect(chains.stx[FINGERPRINT].highestAccountIndex).toBe(0);
    expect(page.store.getState().inMemoryKeys.keys).toEqual({});
  });
});

describe('a Ledger that is not stored for what lies beside it', () => {
  async function connectRefused() {
    start(settingsOnly);
    const page = await openWindow();
    await page.persistor.flush();
    const was = stored();
    const { besideStoredWallet } = await import('@shared/storage/beside-stored-wallet');
    vi.spyOn(besideStoredWallet, 'beforeStoring').mockRejectedValueOnce(new Error('refused'));
    page.addLedger();
    await page.persistor.flush();
    await pass(0);
    expect(stored()).toBe(was);
    // The window goes on with it, and no page says that it is not stored.
    expectOpen(page);
    expect(page.store.getState().wallets.ids).toEqual(['deadbeef']);
    expect(mocks.logged.mock.calls).toEqual([
      ['The state of this window was not stored', { error: 'Error: refused' }],
    ]);
    return page;
  }

  it('is stored with the next change of the window', async () => {
    const page = await connectRefused();
    page.changeSettings();
    await page.persistor.flush();
    await pass(0);
    const next = await openWindow();
    expectOpen(next);
    expect(next.store.getState().wallets.ids).toEqual(['deadbeef']);
  });

  it('is not there any more in a window that opens before', async () => {
    await connectRefused();
    const next = await openWindow();
    expectOpen(next);
    expect(next.store.getState().wallets.ids).toEqual([]);
  });
});

describe('a state that is not migrated', () => {
  const faults: [string, (state: unknown, real: Migration) => unknown][] = [
    [
      'an error',
      () => {
        throw new Error('cannot read "stored key"');
      },
    ],
    ['no answer', () => new Promise(() => undefined)],
  ];
  it.each(
    faults.flatMap(([fault, step]) => [
      [fault, 'a wallet', before, step] as const,
      [fault, 'settings only', settingsOnlyBefore, step] as const,
    ])
  )('for %s stops the window: %s', async (_fault, name, root, step) => {
    start(root);
    const was = stored();
    mocks.inPlace.ofLastMigration = step;
    const page = await openWindow();
    await pass(60_000);
    await expectStopped(page, was);
    expect(JSON.stringify(mocks.logged.mock.calls)).not.toContain('stored key');

    mocks.inPlace.ofLastMigration = null;
    const next = await openWindow();
    if (name === 'a wallet') expectWallet(next);
    else expectOpen(next);
    expect(next.store.getState().settings.userSelectedTheme).toBe('dark');
  });

  it('in time changes nothing once it is', async () => {
    start(before);
    const was = stored();
    const answer = Promise.withResolvers<void>();
    mocks.inPlace.ofLastMigration = async (state, real) => {
      await answer.promise;
      return real(state);
    };
    const page = await openWindow();
    await pass(LIMIT_MS - 1);
    expect(screen.getByText('loading')).toBeTruthy();
    await pass(1);
    expect(screen.getByRole('alert').textContent).toBe(TEXT);
    answer.resolve();
    await pass(0);
    await expectStopped(page, was);
  });

  it.each([
    ['none at all', settingsOnly],
    ['one in a slice of before', { ...settingsOnly, ledger: { bitcoin: { ids: ['a'] } } }],
  ])('to a wallet when one was read stops the window: %s', async (_name, left) => {
    start(before);
    const was = stored();
    mocks.inPlace.ofLastMigration = () => left;
    await expectStopped(await openWindow(), was);
  });

  it('because it is damaged stops the window', async () => {
    start({ ...before, softwareKeys: { ids: ['default'], backup: 'stored key' } });
    const was = stored();
    await expectStopped(await openWindow(), was);
  });
});

describe('a state that is read', () => {
  it.each([
    ['of today', today],
    ['of the layout before', before],
    ['of the first layout', firstLayout],
  ])('opens the wallet: %s', async (_name, root) => {
    start(root);
    const page = await openWindow();
    expectWallet(page);
    page.changeSettings();
    await page.persistor.flush();
    expect(browser.local.all()[ROOT]).toMatchObject({
      settings: { userSelectedTheme: 'light' },
      softwareKeys: { ids: [FINGERPRINT] },
    });
  });

  it.each([
    ['nothing is stored', undefined],
    ['settings only', settingsOnly],
    ['settings only, of the layout before', settingsOnlyBefore],
  ])('opens without a wallet, and one can be stored: %s', async (_name, root) => {
    start(root);
    const page = await openWindow();
    expectOpen(page);
    await page.wallet.createStoredWallet(today, whileShown, nothingBeside);
    expect(browser.local.all()[ROOT]).toEqual(today);
  });
});

describe('a wallet that is damaged', () => {
  const damagedText =
    "The wallet stored in this browser is damaged and can't be opened. Nothing was deleted. You can sign out to remove it from this browser. You can only get it back with its own Secret Key, the words you wrote down. This window can't show them, so sign out only if you have them.";
  const keyless = { [FINGERPRINT]: { type: 'software', id: FINGERPRINT } };
  const damaged = { ...today, softwareKeys: { ...today.softwareKeys, entities: keyless } };
  const sent = vi.fn<(message: unknown) => Promise<unknown>>();

  function isRemoval(message: unknown) {
    return JSON.stringify(message) === JSON.stringify({ method: 'RemoveDamagedWallet' });
  }

  /** The sheet to sign out, with both of its ticks. */
  async function askToSignOut() {
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    const confirm = screen.getByTestId(SettingsSelectors.BtnSignOutActuallyDeleteWallet);
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId(SettingsSelectors.SignOutConfirmHasBackupCheckbox));
    fireEvent.click(screen.getByTestId(SettingsSelectors.SignOutConfirmPasswordDisable));
    await pass(0);
    expect(confirm).toHaveProperty('disabled', false);
    fireEvent.click(confirm);
    await pass(0);
  }

  beforeEach(() => {
    sent.mockReset().mockImplementation(sendToRemovingWorker);
    Object.assign(chrome.runtime, { sendMessage: sent });
  });

  it('is said to be, stays, and goes once the person signs out', async () => {
    start(damaged);
    const was = stored();
    const page = await openWindow();
    expect(screen.getByRole('alert').textContent).toBe(damagedText);
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.queryByText('the first page')).toBeNull();
    expect(page.store.getState()._persist.rehydrated).toBe(false);
    page.addLedger();
    await page.persistor.flush();
    expect(stored()).toBe(was);

    await askToSignOut();
    expect(browser.local.all()).toEqual(freshLimits);
    expect(mocks.reload).toHaveBeenCalledTimes(1);
    expectOpen(await openWindow());
  });

  it.each([
    ['of a newer version', { ...damaged, _persist: { version: 4, rehydrated: true } }],
    ['of an older version', { ...damaged, _persist: { version: 2, rehydrated: true } }],
    ['without a version', { ...damaged, _persist: undefined }],
  ])('is not said to be in a state %s, which can only be loaded again', async (_name, root) => {
    start(root);
    const was = stored();
    const page = await openWindow();
    await expectStopped(page, was);
    expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Reload']);
  });

  it('is not said to be when the storage was not read, which can only be tried again', async () => {
    start(damaged);
    const was = stored();
    browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    const page = await openWindow();
    browser.local.before.clear();
    await expectStopped(page, was);
    expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Reload']);
  });

  it('is not removed once it can be opened, and the window loads again', async () => {
    start(damaged);
    await openWindow();
    await browser.local.put({ [ROOT]: today });
    const was = stored();
    await askToSignOut();
    // The store tells the other pages of its own steps too.
    const removals = sent.mock.calls.flat().filter(isRemoval);
    expect(removals).toHaveLength(1);
    expect(stored()).toBe(was);
    expect(mocks.reload).toHaveBeenCalledTimes(1);
    expectWallet(await openWindow());
  });

  it('stays with a sentence in the sheet when the storage fails', async () => {
    start(damaged);
    const was = stored();
    await openWindow();
    browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    await askToSignOut();
    expect(screen.getByRole('dialog').textContent).toContain(
      'The wallet could not read what is stored in this browser, so nothing was changed. Restart the browser and try again.'
    );
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(stored()).toBe(was);
  });
});

it('the button loads the window again', async () => {
  start('');
  await openWindow();
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(mocks.reload).toHaveBeenCalledTimes(1);
});

it('the page takes the place of the splash screen', async () => {
  const splash = document.createElement('div');
  splash.id = 'splash-screen';
  document.body.append(splash);
  start('');
  await openWindow();
  expect(document.getElementById('splash-screen')).toBeNull();
});
