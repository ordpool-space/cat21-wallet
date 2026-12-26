// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the store of each window with redux-persist, the making and unlocking of a wallet, the
 *         encryption of the Secret Key, the page of an old window, what a lock does to it
 * Faked:  chrome.storage and the lock manager, one of each for all windows; the messages, which
 *         are only noted; the web worker that stretches the password, with one hash
 * Proves: a window shows the Secret Key of its own wallet for its password, and does nothing else
 */
import '@tests/unit/jsdom-bytes';

import { Provider } from 'react-redux';

import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex } from '@noble/hashes/utils';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { givePagesTime } from '@tests/unit/whole-page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every window loads its modules anew.
givePagesTime();

const mocks = vi.hoisted(() => ({
  close: vi.fn<() => void>(),
  whileDeriving: { current: () => Promise.resolve() },
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({ success: vi.fn() }) }));
vi.mock('@shared/crypto/generate-encryption-key', () => ({
  async deriveEncryptionKey({ password, salt }: { password: string; salt: string }) {
    await mocks.whileDeriving.current();
    return bytesToHex(sha512(`${salt} ${password}`).slice(0, 48));
  },
}));
vi.mock('@app/common/account-restoration/account-restore', () => ({
  recurseAccountsForActivity: () => Promise.resolve(0),
}));

const FIRST =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const SECOND = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

/** One coin of nobody, spent to an empty script. */
const RAW_TX = `0200000001${'aa'.repeat(32)}0100000000ffffffff01e803000000000000016a00000000`;

let browser: ReturnType<typeof browserStorage>;
let messages: unknown[] = [];

/** What the messages of a window call the wallet that is stored now. */
async function storedName() {
  const { walletIdOf } = await import('@shared/storage/wallet-of-window');
  return walletIdOf(browser.local.all()[ROOT]);
}

async function openWindow() {
  vi.resetModules();
  const { persistor, store } = await import('@app/store');
  const { keyActions } = await import('@app/store/software-keys/software-key.actions');
  const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
  const wallet = await import('@shared/storage/wallet-of-window');
  const { leaveAfterRemoval, lockWindow } = await import('@app/common/after-other-window');
  const { OldWindow } = await import('./old-window');
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  async function make(phrase: string, password: string) {
    const { bitcoinClient, bnsV2Client, stacksClient } = await import('@leather.io/query');
    store.dispatch(inMemoryKeyActions.generateWalletKey(phrase));
    await store.dispatch(
      keyActions.setWalletEncryptionPassword({
        password,
        shown: { secretKey: phrase, isShown: () => true },
        restored: null,
        btcClient: bitcoinClient({ networkName: 'mainnet', basePath: 'http://localhost' }),
        bnsV2Client: bnsV2Client(),
        stxClient: stacksClient('http://localhost'),
      })
    );
    await persistor.flush();
  }
  return {
    make,
    wallet,
    lockWindow,
    leaveAfterRemoval,
    enter: (phrase: string) => store.dispatch(inMemoryKeyActions.generateWalletKey(phrase)),
    unlock: (password: string) => store.dispatch(keyActions.unlockWalletAction(password)),
    keysInMemory: () => Object.keys(store.getState().inMemoryKeys.keys).length,
    show: () =>
      render(
        <Provider store={store}>
          <OldWindow>
            <p>The page</p>
          </OldWindow>
        </Provider>
      ),
  };
}

/** A window with the first wallet, after another window stored the second one. */
async function openOldWindow({ isUnlocked }: { isUnlocked: boolean }) {
  await (await openWindow()).make(FIRST, 'first password');
  const old = await openWindow();
  if (isUnlocked) await old.unlock('first password');
  old.show();
  const { [ROOT]: root } = browser.local.all();
  await act(() =>
    browser.local.put({
      [ROOT]: Object.assign({}, root, {
        softwareKeys: storedRoot({ wallet: 'another' }).softwareKeys,
      }),
    })
  );
  await browser.session.put({ encryptionKey: 'of another', walletUnlocked: true });
  expect(old.wallet.oldWindow()).toBe('changed');
  messages = [];
  return old;
}
const ROOT = 'persist:root';

function everythingStored() {
  return { local: browser.local.all(), session: browser.session.all() };
}
async function askFor(password: string) {
  fireEvent.click(screen.getByRole('button', { name: 'View Secret Key' }));
  fireEvent.change(await screen.findByLabelText('Enter your password'), {
    target: { value: password },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
}
async function shownWords() {
  fireEvent.click(await screen.findByRole('button', { name: 'Show key' }));
  return screen
    .getAllByTestId(OnboardingSelectors.SecretKey)
    .map(({ textContent }) => textContent?.trim())
    .join(' ');
}

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  localStorage.clear();
  browser = browserStorage();
  messages = [];
  mocks.whileDeriving.current = () => Promise.resolve();
  vi.spyOn(window, 'close').mockImplementation(mocks.close);
  mocks.close.mockClear();
  vi.stubGlobal('chrome', {
    ...chrome,
    storage: browser.chromeStorage,
    tabs: { query: () => Promise.resolve([]), sendMessage: () => Promise.resolve() },
    windows: { getAll: () => Promise.resolve([]) },
    runtime: {
      sendMessage(message: unknown) {
        messages.push(message);
        return Promise.resolve();
      },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an old window', { timeout: 60_000 }, () => {
  it.each([true, false])(
    'shows the Secret Key for the password, stores nothing and tells nobody; unlocked: %s',
    async isUnlocked => {
      const old = await openOldWindow({ isUnlocked });
      const [before, keysBefore] = [everythingStored(), old.keysInMemory()];
      expect(keysBefore).toBe(isUnlocked ? 1 : 0);
      await askFor('first password');
      expect(await shownWords()).toBe(FIRST);

      expect(everythingStored()).toEqual(before);
      expect(messages).toEqual([]);
      expect(old.keysInMemory()).toBe(keysBefore);
      await expect(old.wallet.assertOwnWallet()).rejects.toMatchObject({ refusal: 'changed' });
      expect(mocks.close).not.toHaveBeenCalled();
      // The next look needs the password again.
      fireEvent.click(screen.getByRole('button', { name: 'View Secret Key' }));
      expect(screen.queryByRole('button', { name: 'Show key' })).toBeNull();
      expect(screen.getByLabelText<HTMLInputElement>('Enter your password').value).toBe('');
    }
  );

  it('has the Secret Key only while it is shown, and writes it to no log', async () => {
    const old = await openOldWindow({ isUnlocked: false });
    const logs = (['debug', 'info', 'log', 'warn', 'error'] as const).map(name =>
      vi.spyOn(console, name)
    );
    await askFor('first password');
    await shownWords();
    // Its place closes as another look starts.
    fireEvent.click(screen.getByRole('button', { name: 'View Secret Key' }));
    const { store } = await import('@app/store');
    const everything = JSON.stringify([
      document.body.innerHTML,
      store.getState(),
      everythingStored(),
      messages,
      logs.flatMap(({ mock }) => mock.calls.map(String)),
    ]);
    expect(everything).not.toContain('abandon');
    expect(everything).not.toContain('first password');
    expect(old.keysInMemory()).toBe(0);
  });

  it('says only that a password is wrong', async () => {
    const old = await openOldWindow({ isUnlocked: true });
    const before = everythingStored();
    await askFor('another password');
    expect(await screen.findByText('The password you entered is invalid')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show key' })).toBeNull();
    expect(everythingStored()).toEqual(before);
    expect(messages).toEqual([]);
    expect(old.keysInMemory()).toBe(1);
  });

  it('is locked with the others, stays, and shows nothing without the password', async () => {
    const old = await openOldWindow({ isUnlocked: true });
    const before = everythingStored();
    await askFor('first password');
    await shownWords();
    await act(async () => old.lockWindow(await storedName()));
    expect(screen.queryByRole('button', { name: /key$/u })).toBeNull();
    expect(screen.getByLabelText('Enter your password')).toBeTruthy();
    expect(old.keysInMemory()).toBe(0);
    expect(mocks.close).not.toHaveBeenCalled();
    expect(messages).toEqual([]);
    expect(everythingStored()).toEqual(before);
    await askFor('first password');
    expect(await shownWords()).toBe(FIRST);
  });

  it('shows nothing when it is locked while the password is checked', async () => {
    const old = await openOldWindow({ isUnlocked: true });
    const derived = Promise.withResolvers<void>();
    mocks.whileDeriving.current = () => derived.promise;
    await askFor('first password');
    await act(async () => old.lockWindow(await storedName()));
    derived.resolve();
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>('Enter your password').value).toBe('')
    );
    expect(screen.queryByRole('button', { name: 'Show key' })).toBeNull();
  });

  it('shows a Secret Key that was never stored without a password, also after a lock', async () => {
    const old = await openWindow();
    old.enter(SECOND);
    old.show();
    await act(() => browser.local.put({ [ROOT]: storedRoot({ wallet: 'another' }) }));
    await act(async () => old.lockWindow(await storedName()));
    fireEvent.click(screen.getByRole('button', { name: 'Show Secret Key' }));
    const shown = screen.getAllByTestId(OnboardingSelectors.SecretKey);
    expect(shown.map(({ textContent }) => textContent?.trim()).join(' ')).toBe(SECOND);
    expect(mocks.close).not.toHaveBeenCalled();
  });
});

describe('the password of an old window', () => {
  it.todo('is not called wrong when it was not checked, and opens the Secret Key with the next try');
  it.todo('is not called wrong when it opened the Secret Key and a step after it failed');
  it.todo('that opens nothing is told by what this window holds');
  it.todo('that finds no encrypted Secret Key is told so, and nothing leads out of the window');
});

it('a window with the stored wallet closes with a lock', async () => {
  await (await openWindow()).make(FIRST, 'first password');
  const window = await openWindow();
  window.show();
  await window.lockWindow(await storedName());
  expect(mocks.close).toHaveBeenCalledTimes(1);
});

describe('after another window removed the wallet', { timeout: 60_000 }, () => {
  /** Gives the name of the wallet that is gone. */
  async function removed() {
    const name = await storedName();
    await browser.chromeStorage.local.remove(ROOT);
    return name;
  }

  it('a window of that wallet closes, unless its Secret Key is on the screen', async () => {
    await (await openWindow()).make(FIRST, 'first password');
    const [reading, other] = [await openWindow(), await openWindow()];
    reading.show();
    const gone = await act(removed);
    await askFor('first password');
    await shownWords();
    await reading.leaveAfterRemoval(gone);
    expect(mocks.close).not.toHaveBeenCalled();
    await other.leaveAfterRemoval(gone);
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it('a window tells of a transaction that may be out, without its keys, until it is sure', async () => {
    await (await openWindow()).make(FIRST, 'first password');
    const other = await openWindow();
    const window = await openWindow();
    await window.unlock('first password');
    window.show();
    const { sendNoted } = await import('@app/common/sends-of-window');
    const answer = Promise.withResolvers<string>();
    const sending = sendNoted({ rawTx: RAW_TX, replacedTxid: null }, () => answer.promise);
    expect(window.keysInMemory()).toBe(1);

    const gone = await act(removed);
    const notice = within(screen.getByRole('alert'));
    expect(window.keysInMemory()).toBe(0);
    expect(notice.getByText('The transaction may have been sent')).toBeTruthy();
    expect(notice.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
      'Copy ID',
      'Close',
    ]);
    expect(screen.queryByText('The page')).toBeNull();
    await expect(window.wallet.assertOwnWallet()).rejects.toMatchObject({ refusal: 'changed' });

    // A window without such a transaction starts to close later, and is closed alone.
    const left = window.leaveAfterRemoval(gone);
    await other.leaveAfterRemoval(gone);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    fireEvent.click(notice.getByRole('button', { name: 'Close' }));
    expect(mocks.close).toHaveBeenCalledTimes(2);
    await act(async () => {
      answer.resolve('sent');
      await sending;
      await left;
    });
    expect(mocks.close).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', { name: 'View Secret Key' })).toBeNull();
  });

  it('a window of another wallet stays', async () => {
    const old = await openOldWindow({ isUnlocked: false });
    const gone = await act(removed);
    await old.leaveAfterRemoval(gone);
    const { closeWindow, closeWindowAsAsked } = await import('@shared/utils');
    closeWindow();
    expect(mocks.close).not.toHaveBeenCalled();
    closeWindowAsAsked();
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });
});
