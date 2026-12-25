// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the pages from the start page to the stored wallet, their gates, the store with
 *         redux-persist, the encryption, the removal in the service worker
 * Faked:  chrome.storage and the messages between the tabs, the lock manager, argon2, analytics
 * Proves: the stored wallet is the one whose words a page showed last, and it stays until
 *         another one is stored in its place
 * Not covered: the addresses the service worker watches. It is asked here for the removal of a
 *         wallet alone, and what else a tab sends to it gets no answer.
 */
import '@tests/unit/jsdom-bytes';

import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';

import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { answerAtOnce, derivationAt, loadPasswordWorker } from '@tests/unit/password-worker';
import { sendToRemovingWorker } from '@tests/unit/removing-worker';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import z from 'zod';

import { RouteUrls } from '@shared/route-urls';

const logged = vi.hoisted<string[]>(() => []);
vi.mock('@shared/logger', () => {
  function log(...parts: unknown[]) {
    logged.push(parts.map(part => String(part) + JSON.stringify(part)).join(' '));
  }
  return { logger: { debug: log, info: log, warn: log, error: log } };
});
vi.mock('axios');
vi.mock('@shared/utils/analytics', () => ({
  analytics: { track: () => undefined, untypedTrack: () => undefined, page: () => undefined },
  identifyUser: () => Promise.resolve(),
}));
vi.mock('@app/common/account-restoration/account-restore', () => ({
  recurseAccountsForActivity: () => Promise.resolve(0),
}));
/** The request of a site the wallet is made for, and how its answer ends. */
const site = vi.hoisted<{ request?: object; finish(): Promise<void> }>(() => ({
  finish: () => Promise.resolve(),
}));
vi.mock('@app/common/authentication/use-finish-auth-request', () => ({
  useFinishAuthRequest: () => () => site.finish(),
}));
vi.mock('@app/common/hooks/auth/use-onboarding-state', () => ({
  useOnboardingState: () => ({ decodedAuthRequest: site.request }),
}));
const told = vi.hoisted<string[]>(() => []);
vi.mock('@app/features/toasts/use-toast', () => ({
  useToast: () => ({
    success: (text: string) => void told.push(text),
    error: (text: string) => void told.push(text),
  }),
}));
vi.mock('@app/common/theme-provider', () => ({ useThemeSwitcher: () => ({ theme: 'light' }) }));
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers: () => undefined }));
vi.mock('@app/query/bitcoin/clients/bitcoin-client', () => ({ useBitcoinClient: () => null }));
vi.mock('@app/query/stacks/bns/bns-v2-client', () => ({ useBnsV2Client: () => null }));
vi.mock('@app/store/common/api-clients.hooks', () => ({ useStacksClient: () => null }));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useStacksAccounts: () => [],
}));

const first = 'the first passphrase with 9 Words!';
const second = 'the second passphrase with 9 Words!';
const third = 'the third passphrase with 9 Words!';
/** BIP39 reference vectors. */
const otherWords = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const lastWords = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const thereText = 'A wallet is already stored in this browser.';

type OnMessage = (message: object, sender: object, answer: () => void) => void;
let browser: ReturnType<typeof browserStorage>;
let locks: ReturnType<typeof lockManager>;
let listeners: { tab: number; listener: OnMessage }[] = [];
/** The methods of the messages the tabs sent, and the tabs that closed. */
let sent: string[] = [];
let closed: number[] = [];
/** The tab the test acts in. */
let view = within(document.body);
let tab = 0;
const runtime = {
  onMessage: {
    addListener: (listener: OnMessage) => void listeners.push({ tab, listener }),
    removeListener: () => undefined,
  },
  sendMessage(message: object) {
    if ('method' in message) sent.push(String(message.method));
    for (const other of listeners) {
      if (other.tab !== tab) other.listener(message, {}, () => undefined);
    }
    return sendToRemovingWorker(message);
  },
  getURL: (path: string) => path,
};
beforeEach(() => {
  localStorage.clear();
  browser = browserStorage();
  locks = lockManager();
  listeners = [];
  logged.length = 0;
  sent = [];
  closed = [];
  told.length = 0;
  site.request = undefined;
  site.finish = () => Promise.resolve();
  tab = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map(part => String(part) + JSON.stringify(part)).join(' '));
    });
  }
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Ways() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => void navigate(RouteUrls.ViewSecretKey)}>view the words</button>
      <button onClick={() => void navigate(RouteUrls.ForgotPassword)}>forgot</button>
    </>
  );
}

/** Another tab of the browser: a page and modules of its own, over the one storage. */
async function openWindow(path: string) {
  window.history.replaceState(null, '', '/index.html');
  const { workers } = await loadPasswordWorker();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  vi.stubGlobal('chrome', { ...chrome, runtime, storage: browser.chromeStorage });
  tab += 1;
  const own = tab;
  vi.doMock('@shared/utils', async original => ({
    ...(await original<object>()),
    closeWindow: () => void closed.push(own),
  }));
  const { persistor, store } = await import('@app/store');
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  const { OnboardingGate } = await import('@app/routes/onboarding-gate');
  const { AccountGate } = await import('@app/routes/account-gate');
  const { useOnSignOut } = await import('@app/routes/hooks/use-on-sign-out');
  const { useOnWalletLock } = await import('@app/routes/hooks/use-on-wallet-lock');
  const { useOnChangeAccount } = await import('@app/routes/hooks/use-on-change-account');
  const { closeWithLocked, closeWithRemoved } = await import('@app/common/close-with-wallet');
  const { followAccountSwitch } = await import('@app/common/follow-account-switch');
  const { useCreateAccount } = await import('@app/common/hooks/account/use-create-account');
  const { useKeyActions } = await import('@app/common/hooks/use-key-actions');
  const { confirmLimits, beginTurn } = await import('@app/store/agent-policy/confirm-limits');
  const { WelcomePage } = await import('@app/pages/onboarding/welcome/welcome');
  const { BackUpSecretKeyPage } = await import(
    '@app/pages/onboarding/back-up-secret-key/back-up-secret-key'
  );
  const { SetPasswordPage } = await import('@app/pages/onboarding/set-password/set-password');
  const { SignIn } = await import('@app/pages/onboarding/sign-in/sign-in');
  const { ForgotPassword } = await import('@app/pages/onboarding/sign-in/forgot-password');
  const { ViewSecretKey } = await import('@app/pages/view-secret-key/view-secret-key');
  let actions: ReturnType<typeof useKeyActions> | null = null;
  let create: ReturnType<typeof useCreateAccount> | null = null;
  function Tab({ children }: { children: ReactNode }) {
    useOnWalletLock(walletId => void closeWithLocked(walletId));
    useOnSignOut(walletId => void closeWithRemoved(walletId));
    useOnChangeAccount(followAccountSwitch);
    actions = useKeyActions();
    create = useCreateAccount();
    return <div data-testid="tab">{children}</div>;
  }
  function gated(page: ReactNode, isForRestored = false) {
    return <OnboardingGate isForRestored={isForRestored}>{page}</OnboardingGate>;
  }
  const { container } = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <Tab>
          <Ways />
          <Routes>
            <Route path={RouteUrls.Onboarding} element={gated(<WelcomePage />)} />
            <Route path={RouteUrls.BackUpSecretKey} element={gated(<BackUpSecretKeyPage />)} />
            <Route path={RouteUrls.SetPassword} element={gated(<SetPasswordPage />, true)} />
            <Route path={RouteUrls.SignIn} element={gated(<SignIn />)} />
            <Route path={RouteUrls.ForgotPassword} element={<ForgotPassword />} />
            <Route path={RouteUrls.Unlock} element={<p>asks for the password</p>} />
            <Route path={RouteUrls.ViewSecretKey} element={<ViewSecretKey />} />
            <Route
              path={RouteUrls.Home}
              element={
                <AccountGate>
                  <p>the wallet</p>
                </AccountGate>
              }
            />
          </Routes>
        </Tab>
      </MemoryRouter>
    </Provider>
  );
  view = within(container);
  return {
    view,
    tab,
    store,
    workers,
    signOut: async () => actions?.signOut(),
    createAccount: async () => create?.(),
    switchTo: (accountIndex: number) =>
      actions?.switchAccount({
        fingerprint: store.getState().softwareKeys.ids[0],
        accountIndex,
      }),
    confirmLimits,
    beginTurn,
  };
}
type Tab = Awaited<ReturnType<typeof openWindow>>;
function goTo(other: Pick<Tab, 'view' | 'tab'>) {
  ({ view, tab } = other);
}

function has(id: string) {
  return view.queryByTestId(id) !== null;
}
function where() {
  if (view.queryByText('the wallet')) return 'wallet';
  if (view.queryByText('asks for the password')) return 'unlock page';
  if (has(OnboardingSelectors.SetPasswordBtn)) return 'set password page';
  if (has(OnboardingSelectors.BackUpSecretKeyBtn)) return 'words page';
  if (has(OnboardingSelectors.SignUpBtn)) return 'start page';
  if (has(OnboardingSelectors.SignInBtn)) return 'page for a Secret Key';
  return view.getByTestId('tab').textContent;
}
/** The words the page shows, read off the view. */
function wordsShown() {
  if (view.queryByText('Show key')) {
    fireEvent.click(view.getByTestId(SettingsSelectors.ShowSecretKeyBtn));
  }
  return view
    .getAllByTestId(OnboardingSelectors.SecretKey)
    .map(({ textContent }) => textContent)
    .join(' ');
}
function goBack() {
  fireEvent.click(view.getByTestId(SharedComponentsSelectors.HeaderBackBtn));
}
/** Longer than the page waits after a Secret Key was entered. */
async function settle() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 700));
  });
}
async function submit(password: string) {
  fireEvent.change(await view.findByTestId(OnboardingSelectors.NewPasswordInput), {
    target: { value: password },
  });
  await view.findByText('Strong');
  const button = view.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
}
async function toWords() {
  fireEvent.click(await view.findByTestId(OnboardingSelectors.SignUpBtn));
  await view.findByTestId(OnboardingSelectors.BackUpSecretKeyBtn);
  return wordsShown();
}
async function setPassword(password: string) {
  fireEvent.click(view.getByTestId(OnboardingSelectors.BackUpSecretKeyBtn));
  await submit(password);
}
async function paste(words: string) {
  const input = await view.findByTestId('mnemonic-input-1');
  input.focus();
  fireEvent.paste(input, { clipboardData: { getData: () => words } });
  await settle();
}
/** The question before another wallet takes the place of the stored one, answered with yes. */
function goOn() {
  for (const box of view.getAllByRole('checkbox')) fireEvent.click(box);
  fireEvent.click(view.getByRole('button', { name: 'Remove and restore' }));
}
const storedSchema = z.object({
  softwareKeys: z.object({ salt: z.string(), ids: z.array(z.string()) }),
});
function stored() {
  return browser.local.all()['persist:root'];
}
function walletsStored() {
  const parsed = storedSchema.safeParse(stored());
  return parsed.success ? parsed.data.softwareKeys.ids.length : 0;
}
/** After a restart of the browser: the words the password opens, or what the page says. */
async function opens(password: string) {
  cleanup();
  browser = browserStorage({ local: browser.local.all() });
  listeners = [];
  await openWindow(RouteUrls.ViewSecretKey);
  answerAtOnce();
  fireEvent.change(view.getByTestId(SettingsSelectors.EnterPasswordInput), {
    target: { value: password },
  });
  fireEvent.click(view.getByTestId(SettingsSelectors.UnlockWalletBtn));
  await settle();
  if (has(SettingsSelectors.ShowSecretKeyBtn)) return wordsShown();
  return view.getByTestId('tab').textContent;
}

function walletsShown({ store }: Tab) {
  return store.getState().softwareKeys.ids;
}
function idsStored() {
  return storedSchema.parse(stored()).softwareKeys.ids;
}
/** A tab opened after the wallet was stored, so it shows that one. */
async function openSame(path: string) {
  const same = await openWindow(path);
  expect(walletsShown(same)).toHaveLength(1);
  expect(walletsShown(same)).toEqual(idsStored());
  return same;
}
/** A wallet with the first password, made in a tab while another one was open before. */
async function twoTabsAndAWallet() {
  const older = await openWindow(RouteUrls.Onboarding);
  const mine = await openWindow(RouteUrls.Onboarding);
  const words = await toWords();
  answerAtOnce();
  await setPassword(first);
  await settle();
  expect(where()).toBe('wallet');
  expect(walletsShown(mine)).toHaveLength(1);
  expect(walletsShown(mine)).toEqual(idsStored());
  expect(walletsShown(older)).toEqual([]);
  return { older, mine, words };
}

describe('the stored wallet is the one whose words were shown last', { timeout: 60_000 }, () => {
  it('and opens with its password alone after a restart', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    answerAtOnce();
    await setPassword(first);
    await settle();
    expect(await opens(second)).toContain('The password you entered is invalid');
    expect(await opens(first)).toBe(words);
  });

  it('and asks for its password when the browser session did not take the key', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    browser.session.before.set('set', () => Promise.reject(new Error('no session')));
    answerAtOnce();
    await setPassword(first);
    await settle();
    expect(walletsStored()).toBe(1);
    expect(where()).toBe('unlock page');
    expect(await opens(first)).toBe(words);
  });

  it('and is told as stored when the answer to the site fails after it', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    site.request = {};
    const finish = vi.fn(() => Promise.reject(new Error(`no answer with ${words}`)));
    site.finish = finish;
    answerAtOnce();
    await setPassword(first);
    await settle();
    expect(finish).toHaveBeenCalledTimes(1);
    expect(walletsStored()).toBe(1);
    expect(view.queryByRole('alert')).toBeNull();
    expect(where()).toBe('wallet');
    expect(logged.join('\n')).toContain('The page after a saved wallet did not open');
    expect(logged.join('\n')).not.toContain(words);
    expect(await opens(first)).toBe(words);
  });

  it('and is told as stored when the step right after the write fails', async () => {
    const clear = vi.fn(() => {
      throw new Error('no local storage');
    });
    vi.doMock('@app/common/store-utils', () => ({ partiallyClearLocalStorage: clear }));
    onTestFinished(() => vi.doUnmock('@app/common/store-utils'));
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    answerAtOnce();
    await setPassword(first);
    await settle();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(walletsStored()).toBe(1);
    expect(view.queryByRole('alert')).toBeNull();
    expect(where()).toBe('wallet');
    expect(await opens(first)).toBe(words);
  });

  /** The page was left while the password for its words was being set, and new words shown. */
  async function leaveForNewWords() {
    await openWindow(RouteUrls.Onboarding);
    const left = await toWords();
    await setPassword(first);
    await derivationAt(0);
    goBack();
    goBack();
    await waitFor(() => expect(where()).toBe('start page'));
    const words = await toWords();
    expect(words).not.toBe(left);
    return words;
  }

  it('so nothing is stored for words whose page was left before', async () => {
    const words = await leaveForNewWords();
    answerAtOnce();
    await settle();
    expect(walletsStored()).toBe(0);
    expect(where()).toBe('words page');
    expect(wordsShown()).toBe(words);
  });

  it('so nothing is stored either when the page alone was left, and the words are the same', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    await setPassword(first);
    const derivation = await derivationAt(0);
    goBack();
    derivation.end();
    await settle();
    expect(walletsStored()).toBe(0);
    expect(wordsShown()).toBe(words);
  });

  it('so nothing is stored when the window holds other words by then', async () => {
    const { store } = await openWindow(RouteUrls.Onboarding);
    await toWords();
    await setPassword(first);
    const derivation = await derivationAt(0);
    const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
    act(() => {
      store.dispatch(inMemoryKeyActions.forgetWalletKeys());
      store.dispatch(inMemoryKeyActions.generateWalletKey(otherWords));
    });
    derivation.end();
    await settle();
    expect(walletsStored()).toBe(0);
    expect(view.getByRole('alert').textContent).toContain('was not saved in this browser');
  });

  it.each([
    ['another password', second],
    ['the same password', first],
  ])('when %s is set for them while the first try still runs', async (_, last) => {
    const words = await leaveForNewWords();
    await setPassword(last);
    await derivationAt(1);
    (await derivationAt(0)).end();
    await settle();
    expect(walletsStored()).toBe(0);
    answerAtOnce();
    await settle();
    expect(where()).toBe('wallet');
    expect(walletsStored()).toBe(1);
    expect(await opens(last)).toBe(words);
  });

  it('also when the page is left once the wallet is being written', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    const write = Promise.withResolvers<void>();
    const begun = new Promise<void>(resolve => {
      browser.local.before.set('set', () => {
        if (walletsIn(browser.local.writes.at(-1)) > 0) resolve();
        return walletsIn(browser.local.writes.at(-1)) > 0 ? write.promise : undefined;
      });
    });
    answerAtOnce();
    await setPassword(first);
    await act(() => begun);
    goBack();
    goBack();
    fireEvent.click(await view.findByTestId(OnboardingSelectors.SignUpBtn));
    await act(() => {
      write.resolve();
      return write.promise;
    });
    await settle();
    expect(where()).toBe('wallet');
    expect(await opens(first)).toBe(words);
  });

  it('in the tab that was first, when two tabs save in the same moment', async () => {
    const one = { ...(await openWindow(RouteUrls.Onboarding)), words: await toWords() };
    await setPassword(first);
    const ofOne = await derivationAt(0);
    const two = { ...(await openWindow(RouteUrls.Onboarding)), words: await toWords() };
    await setPassword(second);
    const ofTwo = await derivationAt(0);
    ofOne.end();
    ofTwo.end();
    await settle();
    const inOrder = [
      { ...one, password: first },
      { ...two, password: second },
    ].sort(
      (a, b) =>
        Number(b.view.queryByText('the wallet') !== null) -
        Number(a.view.queryByText('the wallet') !== null)
    );
    const [winner, loser] = inOrder;
    goTo(winner);
    expect(where()).toBe('wallet');
    goTo(loser);
    expect(view.getByRole('alert').textContent).toContain(
      'Your wallet was changed in another window. This Secret Key was not saved in this browser.'
    );
    expect(wordsShown()).toBe(loser.words);
    expect(walletsStored()).toBe(1);
    expect(await opens(winner.password)).toBe(winner.words);
  });

  it('when a new wallet was begun and then another Secret Key entered', async () => {
    await openWindow(RouteUrls.Onboarding);
    await toWords();
    goBack();
    fireEvent.click(await view.findByTestId(OnboardingSelectors.SignInLink));
    await paste(otherWords);
    answerAtOnce();
    await submit(first);
    await settle();
    expect(await opens(first)).toBe(otherWords);
  });

  it('when a Secret Key was entered and then a new wallet made', async () => {
    await openWindow(RouteUrls.Onboarding);
    fireEvent.click(await view.findByTestId(OnboardingSelectors.SignInLink));
    await paste(otherWords);
    expect(where()).toBe('set password page');
    goBack();
    goBack();
    const words = await toWords();
    answerAtOnce();
    await setPassword(first);
    await settle();
    expect(await opens(first)).toBe(words);
  });

  it('after a sign-out in the same window', async () => {
    const mine = await openWindow(RouteUrls.Onboarding);
    await toWords();
    answerAtOnce();
    await setPassword(first);
    await settle();
    await act(() => mine.signOut());
    await settle();
    expect(walletsStored()).toBe(0);
    const words = await toWords();
    answerAtOnce();
    await setPassword(second);
    await settle();
    expect(await opens(second)).toBe(words);
  });

  it('and neither they nor the password nor a key is logged when the storage fails', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    browser.local.before.set('set', () => Promise.reject(new Error(`no room for ${words}`)));
    await setPassword(first);
    const derivation = await derivationAt(0);
    const key = 'ab'.repeat(48);
    derivation.end(key);
    await settle();
    expect(view.getByRole('alert').textContent).toContain('so nothing was changed');
    const all = logged.join('\n');
    expect(all).toContain('The wallet was not saved');
    for (const secret of [words, first, key]) expect(all.includes(secret)).toBe(false);
    browser.local.before.delete('set');
    await waitFor(() =>
      expect(view.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn).disabled).toBe(
        false
      )
    );
    fireEvent.click(view.getByTestId(OnboardingSelectors.SetPasswordBtn));
    answerAtOnce();
    await settle();
    expect(await opens(first)).toBe(words);
  });
});

function walletsIn(write: Record<string, unknown> | undefined) {
  const parsed = storedSchema.safeParse(write?.['persist:root']);
  return parsed.success ? parsed.data.softwareKeys.ids.length : 0;
}

describe('a stored wallet stays', { timeout: 60_000 }, () => {
  it('when a tab opened earlier begins a new one', async () => {
    const { older, mine, words } = await twoTabsAndAWallet();
    const before = stored();
    goTo(older);
    fireEvent.click(view.getByTestId(OnboardingSelectors.SignUpBtn));
    await settle();
    expect(view.getByRole('alert').textContent).toContain(thereText);
    expect(where()).toBe('start page');
    expect(stored()).toEqual(before);
    expect(closed).toEqual([]);
    goTo(mine);
    expect(where()).toBe('wallet');
    expect(await opens(first)).toBe(words);
  });

  it('when a tab opened earlier takes a Secret Key', async () => {
    const { older, words } = await twoTabsAndAWallet();
    const before = stored();
    goTo(older);
    fireEvent.click(view.getByTestId(OnboardingSelectors.SignInLink));
    await paste(otherWords);
    expect(view.getByText(thereText)).toBeTruthy();
    expect(stored()).toEqual(before);
    expect(closed).toEqual([]);
    expect(await opens(first)).toBe(words);
  });

  it('when a tab opened earlier saves a setting', async () => {
    const { older, words } = await twoTabsAndAWallet();
    const before = stored();
    act(() => void older.store.dispatch({ type: 'settings/toggleNotificationsEnabled' }));
    await settle();
    expect(stored()).toEqual(before);
    expect(await opens(first)).toBe(words);
  });

  it('through "Forgot password?" until the question is answered and a password set', async () => {
    const { words } = await twoTabsAndAWallet();
    const before = stored();
    fireEvent.click(view.getByText('forgot'));
    await paste(otherWords);
    expect(view.getByText(/belongs to a different wallet/u)).toBeTruthy();
    expect(stored()).toEqual(before);
    goOn();
    await waitFor(() => expect(where()).toBe('set password page'));
    expect(stored()).toEqual(before);
    const { phraseToRestore } = await import('@app/common/phrase-to-restore');
    expect(phraseToRestore()?.secretKey).toBe(otherWords);
    goBack();
    await settle();
    // The window holds the entered words no longer than their page is shown.
    expect(phraseToRestore()).toBeNull();
    expect(stored()).toEqual(before);
    expect(await opens(first)).toBe(words);
  });

  it.each(['its page was left', 'the window holds other words'])(
    'when the password for the other one is ready and %s by then',
    async what => {
      const { words } = await twoTabsAndAWallet();
      await openSame(RouteUrls.Home);
      const before = JSON.stringify(stored());
      fireEvent.click(view.getByText('forgot'));
      await paste(otherWords);
      goOn();
      await submit(second);
      const derivation = await derivationAt(0);
      if (what === 'its page was left') {
        goBack();
      } else {
        const { keepPhraseToRestore, phraseToRestore } = await import(
          '@app/common/phrase-to-restore'
        );
        const phrase = phraseToRestore();
        expect(phrase?.secretKey).toBe(otherWords);
        if (phrase) keepPhraseToRestore({ ...phrase, secretKey: lastWords });
      }
      derivation.end();
      await settle();
      expect(logged.join('\n')).toContain('The wallet was not saved');
      expect(JSON.stringify(stored())).toBe(before);
      expect(await opens(first)).toBe(words);
    }
  );

  it('until the other one is stored whole, which then opens alone', async () => {
    await twoTabsAndAWallet();
    const writesBefore = browser.local.writes.length;
    fireEvent.click(view.getByText('forgot'));
    await paste(otherWords);
    goOn();
    await submit(second);
    await settle();
    expect(where()).toBe('wallet');
    const written = browser.local.writes
      .slice(writesBefore)
      .filter(items => 'persist:root' in items);
    expect(written.map(walletsIn)).toEqual(written.map(() => 1));
    expect(walletsStored()).toBe(1);
    expect(await opens(first)).toContain('The password you entered is invalid');
    expect(await opens(second)).toBe(otherWords);
  });

  it('when it was stored after the question about the one before', async () => {
    const { mine } = await twoTabsAndAWallet();
    fireEvent.click(view.getByText('forgot'));
    await paste(otherWords);
    goOn();
    await waitFor(() => expect(where()).toBe('set password page'));
    const next = await openWindow(RouteUrls.ForgotPassword);
    answerAtOnce();
    await paste(lastWords);
    goOn();
    await submit(third);
    await settle();
    expect(where()).toBe('wallet');
    const before = stored();

    goTo(mine);
    await submit(second);
    await settle();
    expect(view.getByRole('alert').textContent).toContain('was not saved in this browser');
    expect(stored()).toEqual(before);
    // It asks again, about the wallet that is stored now.
    fireEvent.click(view.getByText('forgot'));
    await paste(otherWords);
    expect(view.getByRole('button', { name: 'Remove and restore' })).toBeTruthy();
    expect(stored()).toEqual(before);
    goTo(next);
    expect(await opens(third)).toBe(lastWords);
  });
});

/** What the tab shows of its Secret Key once it is asked for the password. */
async function viewWords(password: string) {
  fireEvent.click(view.getByText('view the words'));
  fireEvent.change(await view.findByTestId(SettingsSelectors.EnterPasswordInput), {
    target: { value: password },
  });
  answerAtOnce();
  fireEvent.click(view.getByTestId(SettingsSelectors.UnlockWalletBtn));
  await settle();
  return wordsShown();
}
/** The wallet with the first password in one tab, another one with the second stored in its place. */
async function twoTabsWithTwoWallets() {
  const { mine, words } = await twoTabsAndAWallet();
  await act(() => mine.createAccount());
  await settle();
  const other = await openSame(RouteUrls.Home);
  const same = await openSame(RouteUrls.Home);
  goTo(mine);
  fireEvent.click(view.getByText('forgot'));
  await paste(otherWords);
  goOn();
  // Each tab that opens holds the derivations again.
  answerAtOnce();
  await submit(second);
  await settle();
  expect(walletsShown(mine)).toEqual(idsStored());
  expect(walletsShown(mine)).not.toEqual(walletsShown(other));
  expect(walletsShown(same)).toEqual(walletsShown(other));
  return { mine, other, same, words };
}

describe('an account switched in another tab', { timeout: 60_000 }, () => {
  async function switchIn(from: Tab, accountIndex: number) {
    goTo(from);
    sent = [];
    act(() => void from.switchTo(accountIndex));
    await settle();
    expect(sent).toContain('AccountChanged');
  }

  it('leaves the words on the screen', async () => {
    const older = await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    const mine = await openWindow(RouteUrls.Onboarding);
    await toWords();
    answerAtOnce();
    await setPassword(first);
    await settle();
    await switchIn(mine, 0);
    goTo(older);
    expect(where()).toBe('words page');
    expect(wordsShown()).toBe(words);
  });

  it('changes nothing in a tab with another wallet, though both have that account', async () => {
    const { mine, other, words } = await twoTabsWithTwoWallets();
    const account = other.store.getState().active.account;
    expect(account?.accountIndex).toBe(1);
    // Not to its own account 0 either.
    await switchIn(mine, 0);
    expect(mine.store.getState().active.account?.accountIndex).toBe(0);
    expect(other.store.getState().active.account).toEqual(account);
    await switchIn(mine, 1);
    expect(other.store.getState().active.account).toEqual(account);
    goTo(other);
    expect(await viewWords(first)).toBe(words);
  });

  it('changes nothing while the tab has a Secret Key to restore', async () => {
    const { mine } = await twoTabsAndAWallet();
    await act(() => mine.createAccount());
    await settle();
    const restoring = await openSame(RouteUrls.Home);
    const account = restoring.store.getState().active.account;
    fireEvent.click(view.getByText('forgot'));
    await paste(otherWords);
    goOn();
    await view.findByTestId(OnboardingSelectors.NewPasswordInput);
    await switchIn(mine, 0);
    goTo(restoring);
    expect(where()).toBe('set password page');
    expect(restoring.store.getState().active.account).toEqual(account);
  });

  it('is followed by a tab with the same wallet, as far as it has the account', async () => {
    const { mine } = await twoTabsAndAWallet();
    await act(() => mine.createAccount());
    await settle();
    expect(told).toEqual(['Account created!']);
    const same = await openSame(RouteUrls.Home);
    expect(same.store.getState().active.account?.accountIndex).toBe(1);
    await switchIn(mine, 0);
    expect(same.store.getState().active.account?.accountIndex).toBe(0);
    await switchIn(same, 1);
    expect(mine.store.getState().active.account?.accountIndex).toBe(1);
    await switchIn(mine, 2);
    expect(same.store.getState().active.account?.accountIndex).toBe(1);
  });
});

describe('a wallet whose storing was refused', { timeout: 60_000 }, () => {
  it('is not one of the window either, so its pages stay behind the gate', async () => {
    const older = await openWindow(RouteUrls.Onboarding);
    await toWords();
    const mine = await openWindow(RouteUrls.Onboarding);
    await toWords();
    answerAtOnce();
    await setPassword(first);
    await settle();
    const before = stored();
    goTo(older);
    await setPassword(second);
    await settle();
    expect(where()).toBe('set password page');
    expect(older.store.getState().softwareKeys.ids).toEqual([]);
    expect(older.store.getState().wallets.ids).toEqual([]);
    expect(stored()).toEqual(before);
    expect(mine.store.getState().softwareKeys.ids).toHaveLength(1);
  });
});

describe('a lock or a removal in another tab', { timeout: 60_000 }, () => {
  async function lock(from: Tab) {
    goTo(from);
    const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
    act(() => void from.store.dispatch(inMemoryKeyActions.lockWallet()));
    await settle();
  }
  async function remove(from: Tab) {
    goTo(from);
    await act(() => from.signOut());
    await settle();
  }
  it.each([
    ['locks', lock],
    ['removes', remove],
  ])('closes the tab with the same wallet when it %s it', async (_, end) => {
    const { mine } = await twoTabsAndAWallet();
    const same = await openSame(RouteUrls.Home);
    await end(mine);
    // The third one, without a wallet, stays.
    expect(closed).toEqual([same.tab]);
  });

  it('leaves a tab with another wallet open, which still shows its words by password', async () => {
    const { mine, other, same, words } = await twoTabsWithTwoWallets();
    expect(closed).toEqual([]);
    await lock(mine);
    expect(closed).toEqual([]);
    // Nor does a tab with the same wallet close it, since another one is stored.
    await lock(same);
    expect(closed).toEqual([]);
    goTo(other);
    expect(await viewWords(first)).toBe(words);
    // The other way round: a tab whose wallet is not the stored one closes none.
    const newer = await openSame(RouteUrls.Home);
    await lock(other);
    expect(closed).toEqual([]);
    await remove(newer);
    expect(walletsStored()).toBe(0);
    expect(closed).toEqual([mine.tab]);
  });

  it('is not told of by a tab that begins a wallet, until that one is stored', async () => {
    const { resetWallet } = await import('@leather.io/state');
    await openWindow(RouteUrls.Onboarding);
    await toWords();
    goBack();
    fireEvent.click(await view.findByTestId(OnboardingSelectors.SignInLink));
    await paste(otherWords);
    await submit(first);
    const derivation = await derivationAt(0);
    expect(sent).toContain('inMemoryKey/generateWalletKey');
    expect(sent).not.toContain(resetWallet.type);
    expect(walletsStored()).toBe(0);
    derivation.end();
    await settle();
    expect(walletsStored()).toBe(1);
    expect(sent).toContain(resetWallet.type);
  });
});

describe('a wallet that was removed in another tab', { timeout: 60_000 }, () => {
  const connectedSite = 'cats.example';
  const secretsSchema = z.object({
    softwareKeys: z.object({
      ids: z.array(z.string()),
      salt: z.string(),
      entities: z.record(z.string(), z.object({ encryptedSecretKey: z.string() })),
    }),
  });
  /** What only this wallet has: its fingerprint, its salt, its encrypted Secret Key, its site. */
  function ownParts() {
    const { ids, salt, entities } = secretsSchema.parse(stored()).softwareKeys;
    return [...ids, salt, ...ids.map(id => entities[id].encryptedSecretKey), connectedSite];
  }
  function partsIn(entries: unknown, parts: string[]) {
    const all = JSON.stringify(entries);
    return parts.filter(part => all.includes(part));
  }
  /** Those of them that any entry of the local storage has, whatever its name. */
  function partsStored(parts: string[]) {
    return partsIn(browser.local.all(), parts);
  }
  async function makeWalletWithSite() {
    const { mine } = await twoTabsAndAWallet();
    act(
      () =>
        void mine.store.dispatch({
          type: 'appPermissions/updatePermission',
          payload: { origin: connectedSite, requestedAccounts: '2026-01-01T00:00:00.000Z' },
        })
    );
    await settle();
    const parts = ownParts();
    expect(partsStored(parts)).toEqual(parts);
    return { maker: mine, parts };
  }
  async function removeIn(remover: Tab) {
    goTo(remover);
    await act(() => remover.signOut());
    await settle();
  }
  /** A setting that has nothing to do with the wallet, switched, and its write asked for. */
  async function switchSetting({ store }: Tab) {
    const isOn = store.getState().settings.isNotificationsEnabled;
    locks.asked.length = 0;
    act(() => void store.dispatch({ type: 'settings/toggleNotificationsEnabled' }));
    await settle();
    expect(store.getState().settings.isNotificationsEnabled).toBe(!isOn);
    expect(store.getState().softwareKeys.ids).toHaveLength(1);
    expect(store.getState().appPermissions.ids).toEqual([connectedSite]);
    expect(locks.asked).toEqual(['cat21-stored-wallet']);
  }
  /** Each leaves a tab that shows the removed wallet, and what was that wallet's. */
  const tabs = {
    'that wrote its state before': async () => {
      const { maker, parts } = await makeWalletWithSite();
      await removeIn(await openSame(RouteUrls.Home));
      return { tab: maker, parts, isWaiting: false, switchIt: () => switchSetting(maker) };
    },
    'that read its state and stored none of its own': async () => {
      const { maker, parts } = await makeWalletWithSite();
      // A tab stores its state once as it starts.
      const refused = vi.fn(() => Promise.reject(new Error('no space')));
      browser.local.before.set('set', refused);
      const before = stored();
      const reader = await openSame(RouteUrls.Home);
      await settle();
      expect(refused).toHaveBeenCalled();
      expect(stored()).toEqual(before);
      browser.local.before.delete('set');
      await removeIn(maker);
      return { tab: reader, parts, isWaiting: false, switchIt: () => switchSetting(reader) };
    },
    'whose write waits for the removal': async () => {
      const { maker, parts } = await makeWalletWithSite();
      const remover = await openSame(RouteUrls.Home);
      const release: (() => void)[] = [];
      const isHeld = new Promise<void>(resolve => void release.push(resolve));
      browser.local.before.set('remove', () => isHeld);
      goTo(remover);
      const removal = remover.signOut();
      await settle();
      expect(partsStored(parts)).toEqual(parts);
      await switchSetting(maker);
      async function switchIt() {
        browser.local.before.delete('remove');
        release.forEach(run => run());
        await act(() => removal);
        await settle();
      }
      return { tab: maker, parts, isWaiting: true, switchIt };
    },
  };

  it.each(Object.entries(tabs))('is not brought back by a tab %s', async (_, begin) => {
    const { parts, switchIt } = await begin();
    const writesBefore = browser.local.writes.length;
    await switchIt();
    // Not for a moment either, before another tab stores its own state.
    expect(partsIn(browser.local.writes.slice(writesBefore), parts)).toEqual([]);
    expect(partsStored(parts)).toEqual([]);
    expect(JSON.stringify(browser.local.all())).not.toMatch(/encryptedSecretKey|"salt/u);
    expect(walletsStored()).toBe(0);
    expect(logged.join('\n')).toContain('The state of this window was not stored');
  });

  it.each(Object.entries(tabs))(
    'does not touch the one stored after it, in a tab %s',
    async (_, begin) => {
      const { tab: older, parts, isWaiting, switchIt } = await begin();
      if (isWaiting) await switchIt();
      await openWindow(RouteUrls.Onboarding);
      const words = await toWords();
      answerAtOnce();
      await setPassword(second);
      await settle();
      expect(walletsStored()).toBe(1);
      const before = JSON.stringify(browser.local.all());
      await switchSetting(older);
      expect(JSON.stringify(browser.local.all())).toBe(before);
      expect(partsStored(parts)).toEqual([]);
      expect(await opens(second)).toBe(words);
    }
  );
});

describe('a tab with words that are stored nowhere', { timeout: 60_000 }, () => {
  it('stays open when the wallet is removed in another one, and can still store them', async () => {
    const older = await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    const mine = await openWindow(RouteUrls.Onboarding);
    await toWords();
    answerAtOnce();
    await setPassword(first);
    await settle();
    await act(() => mine.signOut());
    await settle();
    expect(closed).toEqual([]);
    goTo(older);
    expect(wordsShown()).toBe(words);
    await setPassword(second);
    await settle();
    expect(await opens(second)).toBe(words);
  });
});

const limits = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
};
describe('the limits of an agent', { timeout: 60_000 }, () => {
  async function save({ store, confirmLimits, beginTurn }: Tab, isEnabled: boolean) {
    const { setPolicyForAccount } = await import('@app/store/agent-policy/agent-policy.slice');
    const accountId = `${store.getState().softwareKeys.ids[0]}:0`;
    const policy = { ...limits, enabled: isEnabled };
    store.dispatch(setPolicyForAccount({ accountId, policy }));
    return act(() =>
      confirmLimits(store, accountId, {
        limits: policy,
        isTurningOff: !isEnabled,
        turn: beginTurn(accountId),
      })
    );
  }
  const policySchema = z.object({
    agentPolicy: z.object({ policies: z.record(z.string(), z.object({ enabled: z.boolean() })) }),
  });
  function storedModes() {
    const { agentPolicy } = policySchema.parse(stored());
    return Object.values(agentPolicy.policies).map(({ enabled }) => enabled);
  }

  it('are stored from each window of the wallet, agent mode turned off too', async () => {
    const { mine } = await twoTabsAndAWallet();
    const other = await openSame(RouteUrls.Home);
    expect(await save(mine, true)).toBe('stored');
    expect(storedModes()).toEqual([true]);
    expect(await save(other, false)).toBe('stored');
    expect(storedModes()).toEqual([false]);
  });

  it('are told as not saved in a window whose wallet is not the stored one', async () => {
    const { mine } = await twoTabsAndAWallet();
    const other = await openSame(RouteUrls.ForgotPassword);
    answerAtOnce();
    await paste(otherWords);
    goOn();
    await submit(second);
    await settle();
    const before = stored();
    expect(walletsShown(other)).toEqual(idsStored());
    expect(walletsShown(mine)).not.toEqual(walletsShown(other));
    goTo(other);
    expect(await save(mine, true)).toBe('agent-mode-stays-off');
    expect(await save(mine, false)).toBe('agent-mode-stays-off');
    expect(stored()).toEqual(before);
  });
});

describe('two windows of a wallet of an earlier version', { timeout: 60_000 }, () => {
  async function unlock({ store }: Tab, password: string) {
    const { keyActions } = await import('@app/store/software-keys/software-key.actions');
    answerAtOnce();
    await act(async () => {
      await store.dispatch(keyActions.unlockWalletAction(password));
    });
  }
  const keysSchema = z.object({ settings: z.object({ isNotificationsEnabled: z.boolean() }) });

  it('both go on storing once one of them has unlocked it and named it by its words', async () => {
    const { words } = await twoTabsAndAWallet();
    // The page wrote its state without the wallet once more while the wallet was being stored.
    logged.length = 0;
    const named = JSON.stringify(stored());
    const { ids } = storedSchema.parse(stored()).softwareKeys;
    await browser.local.put({
      'persist:root': JSON.parse(named.replaceAll(ids[0], '00000000')),
    });
    await browser.chromeStorage.session.remove(['encryptionKey', 'unlocked', 'unlock-id']);
    const other = await openSame(RouteUrls.Home);
    const mine = await openWindow(RouteUrls.Home);
    await unlock(mine, first);
    await settle();
    expect(storedSchema.parse(stored()).softwareKeys.ids).toEqual(ids);

    const was = keysSchema.parse(stored()).settings.isNotificationsEnabled;
    act(() => void other.store.dispatch({ type: 'settings/toggleNotificationsEnabled' }));
    await settle();
    expect(keysSchema.parse(stored()).settings.isNotificationsEnabled).toBe(!was);
    act(() => void mine.store.dispatch({ type: 'settings/toggleNotificationsEnabled' }));
    await settle();
    expect(logged.join('\n')).not.toContain('was not stored');
    expect(await opens(first)).toBe(words);
  });
});

/** The stored state with a second wallet beside the first, under one salt. */
async function storeSecondEntry() {
  const root = z
    .object({
      softwareKeys: z
        .object({ ids: z.array(z.string()), entities: z.record(z.string(), z.unknown()) })
        .passthrough(),
    })
    .passthrough()
    .parse(stored());
  const { softwareKeys } = root;
  const both = {
    ...root,
    softwareKeys: {
      ...softwareKeys,
      ids: [...softwareKeys.ids, 'b2c3d4e5'],
      entities: {
        ...softwareKeys.entities,
        b2c3d4e5: { type: 'software', id: 'b2c3d4e5', encryptedSecretKey: 'ab'.repeat(40) },
      },
    },
  };
  await browser.local.put({ 'persist:root': both });
}
const twoWalletsSentence =
  'Two wallets were saved in this browser at the same time, so your password may not open them. Do not remove or reset anything yet. First find the Secret Key you wrote down. If you wrote down two, keep both: only they can bring your wallets back.';

describe('two wallets that were stored at the same time', { timeout: 60_000 }, () => {
  it('are told after a password that fails, and both stay', async () => {
    await twoTabsAndAWallet();
    await storeSecondEntry();
    expect(await opens(first)).toContain(twoWalletsSentence);
    expect(walletsStored()).toBe(2);
  });
});

describe('a password no key could be derived from', { timeout: 60_000 }, () => {
  const invalid = 'The password you entered is invalid';
  const notChecked = 'The wallet could not check your password. Try again.';
  type Started = Pick<Tab, 'workers'>;
  const ends = {
    fails: async (_: Started) => (await derivationAt(0)).fail(new Error('no memory')),
    'loses its worker': async ({ workers }: Started) => {
      await derivationAt(0);
      workers[0].dispatchEvent(new Event('error'));
    },
  };
  /** The page after a restart, with the password sent and its derivation ended without a key. */
  async function sendInVain(end: (started: Started) => Promise<void>) {
    cleanup();
    browser = browserStorage({ local: browser.local.all() });
    listeners = [];
    const started = await openWindow(RouteUrls.ViewSecretKey);
    fireEvent.change(view.getByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: first },
    });
    fireEvent.click(view.getByTestId(SettingsSelectors.UnlockWalletBtn));
    await end(started);
    await settle();
    return view.getByTestId('tab').textContent;
  }
  function sendAgain() {
    answerAtOnce();
    const button = view.getByTestId<HTMLButtonElement>(SettingsSelectors.UnlockWalletBtn);
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    return settle();
  }

  it.each(Object.entries(ends))(
    'is not called invalid when the derivation %s, and opens the wallet the next time',
    async (_, end) => {
      const { words } = await twoTabsAndAWallet();
      const says = await sendInVain(end);
      expect(says).toContain(notChecked);
      expect(says).not.toContain(invalid);
      await sendAgain();
      expect(wordsShown()).toBe(words);
    }
  );

  it.each(Object.entries(ends))(
    'says nothing of two wallets when the derivation %s, until a key opens none',
    async (_, end) => {
      await twoTabsAndAWallet();
      await storeSecondEntry();
      const says = await sendInVain(end);
      expect(says).toContain(notChecked);
      expect(says).not.toContain(twoWalletsSentence);
      await sendAgain();
      expect(view.getByTestId('tab').textContent).toContain(twoWalletsSentence);
    }
  );
});
