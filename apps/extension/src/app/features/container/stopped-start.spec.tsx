// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the store with redux-persist, the start with its comparison, the pages and notices, the
 *         sheet to sign out, the removal, the encryption of the Secret Key
 * Faked:  chrome.storage, the database, the lock manager, the reload, the address monitor; the web
 *         worker that stretches the password, with one hash
 * Proves: a start that stops says why, and no person with a whole wallet is left without their
 *         words
 */
import '@tests/unit/jsdom-bytes';

import { Provider } from 'react-redux';

import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex } from '@noble/hashes/utils';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { browserDatabase } from '@tests/unit/browser-database';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { noticedStarts, startSentences, stoppedStarts } from '@tests/unit/start-states';
import { givePagesTime } from '@tests/unit/whole-page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { encryptMnemonic } from '@shared/crypto/mnemonic-encryption';
import { copiedWalletOf } from '@shared/storage/wallet-copy';
import { walletIdOf } from '@shared/storage/wallet-of-window';

// Every window loads its modules anew.
givePagesTime();

const mocks = vi.hoisted(() => ({
  reload: vi.fn<() => void>(),
  logged: vi.fn<(...parts: unknown[]) => void>(),
  params: { current: new URLSearchParams() },
}));
vi.mock('@shared/crypto/generate-encryption-key', () => ({
  deriveEncryptionKey: ({ password, salt }: { password: string; salt: string }) =>
    Promise.resolve(bytesToHex(sha512(`${salt} ${password}`).slice(0, 48))),
}));
// The monitors load the signing libraries, which jsdom cannot run.
vi.mock('@background/monitors/address-monitor', () => ({
  forgetMonitoredAddresses: () => undefined,
}));
vi.mock('@app/common/reload-window', () => ({ reloadWindow: mocks.reload }));
vi.mock('@app/common/initial-search-params', () => ({
  initialSearchParams: {
    has: (name: string) => mocks.params.current.has(name),
    get: (name: string) => mocks.params.current.get(name),
  },
}));
vi.mock('@shared/logger', () => ({ logger: { info: vi.fn(), error: mocks.logged } }));

const ROOT = 'persist:root';
const NOTES = 'cat21:wallet-notes';
const PASSWORD = 'first password';
const FIRST =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const SECOND = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const settings = { userSelectedTheme: 'dark', dismissedMessages: [] };
const _persist = { version: 3, rehydrated: true };

/** A state with one wallet for each of the keys, under one salt. */
function rootOf(salt: string, keys: { id: string; encryptedSecretKey: string }[]) {
  const ids = keys.map(({ id }) => id);
  return {
    settings,
    softwareKeys: {
      ids,
      entities: Object.fromEntries(keys.map(key => [key.id, { type: 'software', ...key }])),
      salt,
    },
    wallets: {
      ids,
      entities: Object.fromEntries(
        ids.map(id => [id, { fingerprint: id, type: 'software', name: 'Wallet 1' }])
      ),
    },
    active: { account: { fingerprint: ids[0], accountIndex: 0 } },
    _persist,
  };
}
async function walletOf(secretKey: string, password: string, id: string) {
  const { salt, encryptedSecretKey } = await encryptMnemonic({ secretKey, password });
  return rootOf(salt, [{ id, encryptedSecretKey }]);
}
const stored = await walletOf(FIRST, PASSWORD, '73c5da0a');
const another = await walletOf(SECOND, 'second password', 'b4e3f5ed');
const ledger = {
  settings,
  wallets: { ids: ['deadbeef'], entities: { deadbeef: { type: 'ledger', id: 'deadbeef' } } },
  _persist,
};
const damaged = {
  ...stored,
  softwareKeys: { ...stored.softwareKeys, entities: { x: { type: 'software', id: 'x' } } },
};

let browser: ReturnType<typeof browserStorage>;
let database: ReturnType<typeof browserDatabase>;
const sent = vi.fn<(message: unknown) => Promise<unknown>>();

function failing(): Promise<void> {
  return Promise.reject(new Error('IO error'));
}
function start(local: Record<string, unknown>, copy?: unknown) {
  browser = browserStorage({ local });
  database = browserDatabase(copy === undefined ? {} : { wallet: copy });
  vi.stubGlobal('indexedDB', database.indexedDB);
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  Object.assign(chrome.runtime, { sendMessage: sent });
}
type State = Omit<(typeof stoppedStarts)[string], 'buttons' | 'sentence'>;
function startIn({ stored: root, notes, copy }: State, own: unknown = stored) {
  const roots = { wallet: own, ledger, damaged, none: undefined };
  const id = walletIdOf(roots[root]) ?? '';
  const fields = { begun: null, isEmptyOnPurpose: false, isBesideUnknownCopy: false };
  const notesNow = {
    none: undefined,
    'names the stored wallet gone': { ...fields, gone: [id] },
    unreadable: { gone: 'no list' },
  }[notes];
  const inCopy = { none: undefined, own, another, silent: another }[copy];
  start(
    { ...(root !== 'none' && { [ROOT]: roots[root] }), ...(notesNow && { [NOTES]: notesNow }) },
    inCopy && { version: 1, wallet: copiedWalletOf(inCopy), gone: [] }
  );
  if (copy === 'silent') database.before.set('get', failing);
}

function isSwitched(hasSecondCopy: boolean) {
  vi.doMock('@shared/storage/second-copy-switch', () => ({ hasSecondCopy }));
}

async function openWindow() {
  cleanup();
  vi.resetModules();
  const { persistor, store } = await import('@app/store');
  const { StoredState } = await import('./stored-state');
  const { StartNotices } = await import('./start-notices');
  const { PersistGate } = await import('redux-persist/integration/react');
  const outcome = await import('@shared/storage/start-outcome');
  render(
    <Provider store={store}>
      <StoredState>
        <PersistGate loading={<p>loading</p>} persistor={persistor}>
          <StartNotices />
          <p>the first page</p>
        </PersistGate>
      </StoredState>
    </Provider>
  );
  await waitFor(() => expect(screen.queryByText('loading')).toBeNull());
  return { store, outcome };
}
async function workerStarts() {
  vi.resetModules();
  await (await import('@shared/storage/start-stored-wallet')).startStoredWallet();
}

/** The page of a start that stopped, once it is there. */
function pageOf(name: string) {
  const [reason] = name.split(',');
  const today = { damaged: 'stored-wallet-damaged', unreadable: 'stored-state-unreadable' };
  const id = Object.entries(today).find(([of]) => of === reason)?.[1] ?? `stored-wallet-${reason}`;
  return screen.findByTestId(id);
}
function buttons() {
  return screen.queryAllByRole('button').map(({ textContent }) => textContent);
}
function everythingStored() {
  return { local: browser.local.all(), session: browser.session.all(), copy: database.all() };
}

async function viewButton() {
  return screen.findByRole('button', { name: 'View Secret Key' });
}
function enterPassword(field: HTMLElement, password: string) {
  fireEvent.change(field, { target: { value: password } });
  const form = field.closest('form');
  if (form) fireEvent.click(within(form).getByRole('button', { name: 'Continue' }));
}
async function shownWords() {
  fireEvent.click(await screen.findByRole('button', { name: 'Show key' }));
  const words = screen.getAllByTestId(OnboardingSelectors.SecretKey);
  return words.map(({ textContent }) => textContent?.trim()).join(' ');
}
async function viewWords() {
  fireEvent.click(await viewButton());
  enterPassword(await screen.findByLabelText('Enter your password'), PASSWORD);
  return shownWords();
}
/** The sheet every sign-out has, with both of its ticks. For a Ledger it has none. */
async function removeWallet({ isLedger = false } = {}) {
  fireEvent.click(await screen.findByRole('button', { name: 'Remove wallet' }));
  const confirm = screen.getByTestId(SettingsSelectors.BtnSignOutActuallyDeleteWallet);
  expect(confirm).toHaveProperty('disabled', !isLedger);
  if (!isLedger) {
    fireEvent.click(screen.getByTestId(SettingsSelectors.SignOutConfirmHasBackupCheckbox));
    fireEvent.click(screen.getByTestId(SettingsSelectors.SignOutConfirmPasswordDisable));
  }
  await waitFor(() => expect(confirm).toHaveProperty('disabled', false));
  fireEvent.click(confirm);
}

beforeEach(() => {
  vi.clearAllMocks();
  isSwitched(true);
  // Loaded with the switch as the case has it.
  sent.mockReset().mockImplementation(async message => {
    const { sendToRemovingWorker } = await import('@tests/unit/removing-worker');
    return sendToRemovingWorker(message);
  });
  mocks.params.current = new URLSearchParams();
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
  vi.doUnmock('@shared/storage/second-copy-switch');
  vi.unstubAllGlobals();
});

describe('a start that stops', () => {
  it.each(Object.entries(stoppedStarts))(
    'has its sentence and its buttons, no other, and stores nothing: %s',
    async (name, state) => {
      startIn(state);
      const before = everythingStored();
      await openWindow();
      const page = await pageOf(name);
      expect(within(page).getByRole('alert').textContent).toBe(startSentences[state.sentence]);
      await waitFor(() => expect(buttons()).toEqual(state.buttons));
      expect(screen.queryByText('the first page')).toBeNull();
      expect(everythingStored()).toEqual(before);
      expect(browser.local.writes).toEqual([]);
    }
  );

  it.each(Object.entries(stoppedStarts))(
    'has no page of the second copy before the switch: %s',
    async (_name, state) => {
      isSwitched(false);
      startIn(state);
      const copy = database.all();
      await openWindow();
      if (state.stored === 'damaged') {
        expect(screen.getByRole('alert').textContent).toBe(startSentences.damaged);
        expect(buttons()).toEqual(['Reload', 'Sign out']);
      } else if (state.notes === 'unreadable') {
        // Nobody writes notes before the switch, so this page is the one of any unreadable storage.
        expect(screen.getByRole('alert').textContent).toBe(startSentences.unreadable);
        expect(buttons()).toEqual(['Reload']);
      } else {
        expect(await screen.findByText('the first page')).toBeTruthy();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(buttons()).toEqual([]);
      }
      expect(database.all()).toEqual(copy);
    }
  );

  it('has "Reload" in place of the buttons when the storage gives no answer to them', async () => {
    startIn(stoppedStarts['two-wallets']);
    browser.local.before.set('get', () =>
      screen.queryByTestId('stored-wallet-two-wallets') ? failing() : undefined
    );
    await openWindow();
    await waitFor(() => expect(buttons()).toEqual(['Reload']));
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it('is said also when the wallet of the copy could not take the place of one that is gone', async () => {
    startIn({ ...stoppedStarts.gone, copy: 'another' });
    browser.local.before.set('set', failing);
    await openWindow();
    const page = await pageOf('gone');
    expect(within(page).getByRole('alert').textContent).toBe(startSentences.A);
    expect(await viewWords()).toBe(FIRST);
  });
});

describe('"View Secret Key"', () => {
  const beside = Object.entries(stoppedStarts).filter(([, state]) =>
    state.buttons.includes('View Secret Key')
  );
  it.each(beside)(
    'shows the words after the right password, and not after a wrong one: %s',
    async (_name, state) => {
      startIn(state);
      await openWindow();
      fireEvent.click(await viewButton());
      const field = await screen.findByLabelText('Enter your password');
      enterPassword(field, 'second password');
      expect(await screen.findByText('The password you entered is invalid')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Show key' })).toBeNull();
      enterPassword(field, PASSWORD);
      expect(await shownWords()).toBe(FIRST);
      // The next look needs the password again.
      fireEvent.click(await viewButton());
      expect(screen.queryByTestId(OnboardingSelectors.SecretKey)).toBeNull();
      expect(screen.getByLabelText<HTMLInputElement>('Enter your password').value).toBe('');
    }
  );

  it('is there when the storage gave no answer at the start and answers now', async () => {
    startIn({ stored: 'wallet', notes: 'none', copy: 'own' });
    browser.local.before.set('get', () =>
      screen.queryByTestId('stored-state-unreadable') ? undefined : failing()
    );
    await openWindow();
    expect((await screen.findByRole('alert')).textContent).toBe(startSentences.unreadable);
    expect(await viewWords()).toBe(FIRST);
  });

  const { salt } = stored.softwareKeys;
  const [entry] = Object.values(stored.softwareKeys.entities);
  const older = {
    settings,
    softwareKeys: { ids: ['default'], entities: { default: { ...entry, id: 'default', salt } } },
    chains: { stx: { default: { highestAccountIndex: 0, currentAccountIndex: 0 } } },
    _persist: { version: 2, rehydrated: true },
  };
  const newer = { ...stored, _persist: { version: 4, rehydrated: true } };
  it.each([
    ['in the layout before', older],
    ['stored by a newer version', newer],
  ])('is there for a wallet %s', async (_what, root) => {
    startIn(stoppedStarts.unreadable, root);
    const before = everythingStored();
    await openWindow();
    expect(await viewWords()).toBe(FIRST);
    expect(everythingStored()).toEqual(before);
  });

  it('has a way to each Secret Key when two are stored', async () => {
    const second = await encryptMnemonic({ secretKey: SECOND, password: 'second password' });
    const [key] = Object.values(another.softwareKeys.entities);
    // Each has a password of its own, and only the first one the salt of the state.
    const two = rootOf(salt, [entry, { ...key, encryptedSecretKey: second.encryptedSecretKey }]);
    startIn(stoppedStarts['two-wallets'], two);
    await openWindow();
    fireEvent.click(await viewButton());
    const [first, other] = await screen.findAllByLabelText('Enter your password');
    enterPassword(other, 'second password');
    // Never that the password is wrong.
    expect(await screen.findByText(/^Two wallets were saved in this browser/u)).toBeTruthy();
    enterPassword(first, PASSWORD);
    expect(await shownWords()).toBe(FIRST);
  });

  it('unlocks nothing, stores nothing, tells nobody and writes the words to no log', async () => {
    startIn(stoppedStarts['two-wallets']);
    const before = everythingStored();
    const { store } = await openWindow();
    sent.mockClear();
    expect(await viewWords()).toBe(FIRST);
    expect(everythingStored()).toEqual(before);
    expect(store.getState().inMemoryKeys.keys).toEqual({});
    expect(sent).not.toHaveBeenCalled();
    expect(JSON.stringify([store.getState(), mocks.logged.mock.calls])).not.toContain('abandon');
  });
});

describe('"Remove wallet"', () => {
  it.each(['two-wallets', 'two-wallets, one on a Ledger'])(
    'asks for the usual confirmation, and the wallet of the copy is back after it: %s',
    async name => {
      startIn(stoppedStarts[name]);
      const removed = walletIdOf(browser.local.all()[ROOT]);
      await openWindow();
      await removeWallet({ isLedger: stoppedStarts[name].stored === 'ledger' });
      await waitFor(() => expect(mocks.reload).toHaveBeenCalledTimes(1));
      expect(removed).not.toBeNull();
      expect(browser.local.all()).not.toHaveProperty([ROOT]);

      await openWindow();
      expect(await screen.findByText('the first page')).toBeTruthy();
      expect(walletIdOf(browser.local.all()[ROOT])).toBe(walletIdOf(another));
      expect(screen.getByTestId('wallet-came-back').textContent).toContain(startSentences.E);
    }
  );

  it.each(['gone', 'gone-copy-not-known', 'unreadable'])(
    'leaves a way to a new wallet: %s',
    async name => {
      startIn(stoppedStarts[name]);
      await openWindow();
      await removeWallet();
      await waitFor(() => expect(mocks.reload).toHaveBeenCalledTimes(1));
      await openWindow();
      expect(await screen.findByText('the first page')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    }
  );

  it.each(['two-wallets', 'unreadable'])(
    'is not there for a wallet the window did not stop for, and neither are its words: %s',
    async name => {
      startIn(stoppedStarts[name]);
      const id = `stored-${name === 'unreadable' ? 'state-unreadable' : 'wallet-two-wallets'}`;
      browser.local.before.set('get', () => {
        if (!screen.queryByTestId(id)) return undefined;
        browser.local.before.clear();
        return browser.local.put({ [ROOT]: another });
      });
      await openWindow();
      await waitFor(() => expect(browser.local.all()[ROOT]).toEqual(another));
      await waitFor(() => expect(buttons()).toEqual(['Reload']));
    }
  );

  it.each(['gone', 'unreadable'])(
    'is not there when the words of the wallet cannot be shown: %s',
    async name => {
      // The oldest layout: the state is text.
      startIn(stoppedStarts[name], JSON.stringify(stored));
      await openWindow();
      await pageOf(name);
      await waitFor(() => expect(buttons()).toEqual(['Reload']));
      expect(browser.local.all()[ROOT]).toBe(JSON.stringify(stored));
    }
  );

  // Each with a sentence of its own, and for two wallets alone.
  it.todo('says on the page of two wallets which one it removes, beside "View Secret Key"');
  it.todo('says on the page of two wallets which one it removes when that is on a Ledger');
  it.todo('says in the sheet that it is one of two wallets, beside the tick for the backup');
  it.todo('says neither for one wallet, nor in the sheet of any other sign-out');

  it('stays with a sentence in the sheet when the storage fails', async () => {
    startIn(stoppedStarts['two-wallets']);
    await openWindow();
    await viewButton();
    const before = everythingStored();
    browser.local.before.set('get', failing);
    await removeWallet();
    await waitFor(() =>
      expect(screen.getByRole('dialog').textContent).toContain(
        'The wallet could not read what is stored in this browser, so nothing was changed. Restart the browser and try again.'
      )
    );
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(everythingStored()).toEqual(before);
  });
});

describe('the page for a browser in which nobody knows whether a wallet is there', () => {
  async function pageWithTick() {
    await openWindow();
    const page = await pageOf('copy-not-known');
    return {
      tick: within(page).getByLabelText(startSentences.noWalletTick),
      goOn: within(page).getByRole('button', { name: 'Create or restore a wallet' }),
    };
  }

  it('has its button free only with the tick, and the button opens the first page', async () => {
    startIn(stoppedStarts['copy-not-known']);
    const { tick, goOn } = await pageWithTick();
    expect(tick).toHaveProperty('checked', false);
    fireEvent.click(goOn);
    expect(goOn).toHaveProperty('disabled', true);
    fireEvent.click(tick);
    expect(goOn).toHaveProperty('disabled', false);
    fireEvent.click(tick);
    expect(goOn).toHaveProperty('disabled', true);
    expect(screen.queryByText('the first page')).toBeNull();
    fireEvent.click(tick);
    fireEvent.click(goOn);
    expect(await screen.findByText('the first page')).toBeTruthy();
    expect(screen.queryByTestId('stored-wallet-copy-not-known')).toBeNull();
  });

  it('stores nothing with the tick, and the next window asks again', async () => {
    startIn(stoppedStarts['copy-not-known']);
    const { tick, goOn } = await pageWithTick();
    fireEvent.click(tick);
    fireEvent.click(goOn);
    await screen.findByText('the first page');
    expect(Object.keys(browser.local.all()).filter(name => name.startsWith('cat21:'))).toEqual([]);
    expect((await pageWithTick()).tick).toHaveProperty('checked', false);
  });
});

describe('a notice in the open wallet', () => {
  const ids: Record<string, string> = { C: 'wallet-copy-not-read', E: 'wallet-came-back' };
  const noAnswer = noticedStarts['the copy gives no answer'];
  const cameBack = noticedStarts['the wallet came back'];

  it.each(Object.entries(noticedStarts))(
    'is there with its sentence, beside the page: %s',
    async (_name, state) => {
      startIn({ ...state });
      await openWindow();
      const notice = await screen.findByTestId(ids[state.sentence]);
      expect(notice.textContent).toContain(startSentences[state.sentence]);
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByText('the first page')).toBeTruthy();
    }
  );

  it.each(Object.entries(noticedStarts))(
    'is not there before the switch: %s',
    async (_name, state) => {
      isSwitched(false);
      startIn({ ...state });
      await openWindow();
      expect(await screen.findByText('the first page')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    }
  );

  it('that the wallet came back stays in every window until the person closes it once', async () => {
    startIn({ ...cameBack });
    // No window is there to say it.
    await workerStarts();
    for (const _window of [1, 2]) {
      await openWindow();
      expect(await screen.findByTestId('wallet-came-back')).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(browser.local.all()['cat21:wallet-came-back'] ?? null).toBeNull());
    await openWindow();
    expect(await screen.findByText('the first page')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('of the copy goes when it is closed, and is there again in the next window', async () => {
    startIn({ ...noAnswer });
    await openWindow();
    await screen.findByTestId('wallet-copy-not-read');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await openWindow();
    expect(await screen.findByTestId('wallet-copy-not-read')).toBeTruthy();
  });

  it('is only of the wallet the window shows', async () => {
    startIn({ ...noAnswer });
    const { outcome } = await openWindow();
    await screen.findByTestId('wallet-copy-not-read');
    act(() => outcome.tellStartOutcome({ ...outcome.startOutcome(), walletId: 'another' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is not in the window of a request', async () => {
    startIn({ ...noAnswer });
    mocks.params.current = new URLSearchParams('tabId=1');
    await openWindow();
    expect(await screen.findByText('the first page')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
