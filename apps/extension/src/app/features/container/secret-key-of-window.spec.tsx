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

import { type ReactNode, useState } from 'react';
import { Provider } from 'react-redux';

import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex } from '@noble/hashes/utils';
import { encryptMnemonic } from '@stacks/encryption';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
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
// Its services start with the app.
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers: () => undefined }));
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
  const { keepMade } = await import('@app/common/backed-up-key');
  const wallet = await import('@shared/storage/wallet-of-window');
  const { leaveAfterRemoval, lockWindow } = await import('@app/common/after-other-window');
  const { OldWindow } = await import('./old-window');
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  async function make(phrase: string, password: string) {
    const { bitcoinClient, bnsV2Client, stacksClient } = await import('@leather.io/query');
    // As the app notes the words it makes.
    keepMade(phrase);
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
    showPage: (page: ReactNode) =>
      render(
        <Provider store={store}>
          <OldWindow>{page}</OldWindow>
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
  it('takes the place of the password page when the unlock is the first to find it out', async () => {
    await (await openWindow()).make(FIRST, 'first password');
    const locked = await openWindow();
    const { RequestPassword } = await import('@app/components/request-password');
    const { MemoryRouter } = await import('react-router');
    const { LeatherQueryProvider } = await import('@app/query/leather-query-provider');
    const { defaultNetworksKeyedById } = await import('@leather.io/models');
    const { QueryClient } = await import('@tanstack/react-query');
    locked.showPage(
      <LeatherQueryProvider
        client={new QueryClient()}
        network={defaultNetworksKeyedById.mainnet}
        environment={{ env: 'testing', github: { org: '', repo: '' } }}
      >
        <MemoryRouter>
          <RequestPassword />
        </MemoryRouter>
      </LeatherQueryProvider>
    );
    browser.stopTelling();
    const { [ROOT]: root } = browser.local.all();
    const { softwareKeys } = storedRoot({ wallet: 'another' });
    await browser.local.put({ [ROOT]: Object.assign({}, root, { softwareKeys }) });
    const before = everythingStored();
    expect(screen.queryByTestId('old-window')).toBeNull();

    fireEvent.change(screen.getByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: 'first password' },
    });
    fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
    const notice = await screen.findByTestId('old-window');
    expect(notice.textContent).toContain('Another window changed the wallet in this browser.');
    expect(screen.queryByTestId(SettingsSelectors.UnlockWalletBtn)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(everythingStored()).toEqual(before);
  });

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

describe('the password of an old window', { timeout: 60_000 }, () => {
  const texts = {
    invalid: 'The password you entered is invalid',
    notChecked: 'The wallet could not check your password. Try again.',
    damaged:
      'The wallet could not read your encrypted Secret Key. This is not about your password. Do not remove or reset the wallet.',
    noSalt:
      'The wallet could not open your Secret Key with this password. If you are sure the password is right, do not remove or reset the wallet.',
    notFinished:
      'The wallet could not finish this step. This is not about your password. Do not remove or reset the wallet. Try again.',
    twoWallets:
      'Two wallets were saved in this browser at the same time, so your password may not open them. Do not remove or reset anything yet. First find the Secret Key you wrote down. If you wrote down two, keep both: only they can bring your wallets back.',
  };
  function noKey() {
    return Promise.reject(new Error('no memory'));
  }
  function withoutSalt() {
    return encryptMnemonic(FIRST, 'first password').then(bytesToHex);
  }
  function openWindowAfter(local: Record<string, unknown>) {
    browser = browserStorage({ local });
    vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
    return openWindow();
  }

  interface OwnWallet {
    /** In place of the entry the wallet made. */
    entry?: string;
    hasSalt?: boolean;
    hasSecondEntry?: boolean;
  }
  /** A window with the first wallet, after another window stored one with the same password. */
  async function openOldWindowWith({ entry, hasSalt = true, hasSecondEntry }: OwnWallet = {}) {
    await (await openWindow()).make(SECOND, 'first password');
    const { [ROOT]: another } = browser.local.all();
    await (await openWindowAfter({})).make(FIRST, 'first password');
    const root = JSON.parse(JSON.stringify(browser.local.all()[ROOT]));
    const [id] = root.softwareKeys.ids;
    if (entry !== undefined) root.softwareKeys.entities[id].encryptedSecretKey = entry;
    if (!hasSalt) delete root.softwareKeys.salt;
    if (hasSecondEntry) {
      root.softwareKeys.ids.push('ffffffff');
      root.softwareKeys.entities.ffffffff = { ...root.softwareKeys.entities[id], id: 'ffffffff' };
    }
    const old = await openWindowAfter({ [ROOT]: root });
    old.show();
    await act(() => browser.local.put({ [ROOT]: another }));
    expect(old.wallet.oldWindow()).toBe('changed');
    messages = [];
    return old;
  }
  function continueButton() {
    return screen.getByRole<HTMLButtonElement>('button', { name: 'Continue' });
  }
  function notice() {
    return screen.getByTestId('old-window').textContent;
  }
  /** Beside the notice of the window, which is an alert too. */
  async function sentence() {
    return (await screen.findByText(text => Object.values(texts).includes(text))).textContent;
  }

  it('is not called wrong when it was not checked, and opens the Secret Key with the next try', async () => {
    const old = await openOldWindowWith();
    const before = everythingStored();
    mocks.whileDeriving.current = noKey;
    await askFor('first password');
    expect(await sentence()).toBe(texts.notChecked);
    expect(notice()).toContain('First write down the Secret Key of the wallet you see here');
    expect(continueButton().disabled).toBe(false);
    expect(everythingStored()).toEqual(before);

    mocks.whileDeriving.current = () => Promise.resolve();
    fireEvent.click(continueButton());
    // The stored wallet opens with the same password: these are the words of this window.
    expect(await shownWords()).toBe(FIRST);
    expect(everythingStored()).toEqual(before);
    expect(messages).toEqual([]);
    expect(old.keysInMemory()).toBe(0);
  });

  it('is not called wrong when it opened the Secret Key and a step after it failed', async () => {
    const old = await openOldWindowWith({ entry: await withoutSalt(), hasSalt: false });
    const before = everythingStored();
    mocks.whileDeriving.current = noKey;
    await askFor('first password');
    expect(await sentence()).toBe(texts.notFinished);
    expect(notice()).toContain('First write down the Secret Key of the wallet you see here');
    expect(continueButton().disabled).toBe(false);

    mocks.whileDeriving.current = () => Promise.resolve();
    fireEvent.click(continueButton());
    expect(await shownWords()).toBe(FIRST);
    expect(everythingStored()).toEqual(before);
    expect(messages).toEqual([]);
    expect(old.keysInMemory()).toBe(0);
  });

  it.each([
    { what: 'a damaged entry', own: () => Promise.resolve({ entry: 'abcd' }), text: texts.damaged },
    {
      what: 'no salt',
      own: async () => ({ entry: await withoutSalt(), hasSalt: false }),
      text: texts.noSalt,
    },
    {
      what: 'two wallets',
      own: () => Promise.resolve({ hasSecondEntry: true }),
      text: texts.twoWallets,
    },
    { what: 'one wallet', own: () => Promise.resolve({}), text: texts.invalid },
  ])('that opens nothing is told by what this window holds: $what', async ({ own, text }) => {
    const old = await openOldWindowWith(await own());
    const before = everythingStored();
    await askFor('another password');
    expect(await sentence()).toBe(text);
    expect(notice()).toContain('First write down the Secret Key of the wallet you see here');
    expect(continueButton().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Enter your password'), { target: { value: 'next' } });
    expect(continueButton().disabled).toBe(false);
    expect(everythingStored()).toEqual(before);
    expect(messages).toEqual([]);
    expect(old.keysInMemory()).toBe(0);
  });

  it('that finds no encrypted Secret Key is told so, and nothing leads out of the window', async () => {
    await (await openWindow()).make(FIRST, 'first password');
    const { store } = await import('@app/store');
    const { SecretKeyOfWindow } = await import('./secret-key-of-window');
    const { configureStore } = await import('@reduxjs/toolkit');
    const state = JSON.parse(JSON.stringify(store.getState()));
    delete state.softwareKeys.entities[state.softwareKeys.ids[0]].encryptedSecretKey;
    const before = everythingStored();
    messages = [];
    render(
      <Provider store={configureStore({ reducer: () => state })}>
        <SecretKeyOfWindow />
      </Provider>
    );
    fireEvent.change(await screen.findByLabelText('Enter your password'), {
      target: { value: 'first password' },
    });
    fireEvent.click(continueButton());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(texts.damaged);
    expect(continueButton().disabled).toBe(true);
    expect(everythingStored()).toEqual(before);
    expect(messages).toEqual([]);
  });

  /** The page of a window that crashed, over this state. */
  async function showCrashPage(state: object) {
    vi.stubGlobal('VERSION', '0.0.0');
    // React writes the caught error to the console as well.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { RouterErrorBoundary } = await import('@app/features/errors/app-error-boundary');
    const { RouterProvider, createMemoryRouter } = await import('react-router');
    const { configureStore } = await import('@reduxjs/toolkit');
    function Crash(): null {
      throw new Error('a crash');
    }
    const router = createMemoryRouter([
      { path: '/', element: <Crash />, errorElement: <RouterErrorBoundary /> },
    ]);
    render(
      <Provider store={configureStore({ reducer: () => state })}>
        <RouterProvider router={router} />
      </Provider>
    );
    await screen.findByText('Before you reload, make sure you have your Secret Key written down.');
  }

  it.each([
    { place: 'an old window', entry: 'abcd' },
    { place: 'the page after a crash', entry: 'abcd' },
    { place: 'the page after a crash', entry: undefined },
  ])(
    'that cannot be read never sends the person out of $place: $entry',
    async ({ place, entry }) => {
      if (place === 'an old window') await openOldWindowWith({ entry });
      else {
        await (await openWindow()).make(FIRST, 'first password');
        const { store } = await import('@app/store');
        const state = JSON.parse(JSON.stringify(store.getState()));
        state.softwareKeys.entities[state.softwareKeys.ids[0]].encryptedSecretKey = entry;
        await showCrashPage(state);
      }
      await askFor('first password');
      expect(await sentence()).toBe(texts.damaged);
      expect(document.body.textContent).not.toMatch(/close the browser|restore your wallet/iu);
    }
  );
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

  it('a window that showed its words at a lock, and was unlocked since, has no way to them', async () => {
    await (await openWindow()).make(FIRST, 'first password');
    const window = await openWindow();
    await window.unlock('first password');
    const { usePhraseOnScreen } = await import('@app/common/phrase-on-screen');
    function Words() {
      const [isShown, setIsShown] = useState(true);
      usePhraseOnScreen('stored', isShown);
      return <button onClick={() => setIsShown(false)}>Leave the words</button>;
    }
    window.showPage(<Words />);
    const { forgetKeys } = await import('@app/common/after-other-window');
    act(forgetKeys);
    fireEvent.click(screen.getByRole('button', { name: 'Leave the words' }));
    await act(() => window.unlock('first password'));
    expect(window.keysInMemory()).toBe(1);

    const { sendNoted } = await import('@app/common/sends-of-window');
    const answer = Promise.withResolvers<string>();
    const sending = sendNoted({ rawTx: RAW_TX, replacedTxid: null }, () => answer.promise);
    await act(removed);
    expect(window.keysInMemory()).toBe(0);
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'View Secret Key' })).toBeNull();
    await act(async () => {
      answer.resolve('sent');
      await sending;
    });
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
