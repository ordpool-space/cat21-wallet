// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the pages from the start page to the stored wallet, their gates, the store with
 *         redux-persist, the encryption, the removal in the service worker
 * Faked:  chrome.storage and the messages between the tabs, the lock manager, argon2, analytics,
 *         the reload of a tab, which is only noted
 * Proves: the stored wallet is the one whose words a page showed last, and it stays until
 *         another one is stored in its place; its words bring it back once its key is damaged
 * Not covered: the addresses the service worker watches. It is asked here for the removal of a
 *         wallet alone, and what else a tab sends to it gets no answer.
 */
import '@tests/unit/jsdom-bytes';

import { type ReactNode, useState } from 'react';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';

import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { connectToLimits, limitsOf } from '@tests/unit/limits-port';
import { answerAtOnce, derivationAt, loadPasswordWorker } from '@tests/unit/password-worker';
import { sendToRemovingWorker } from '@tests/unit/removing-worker';
import { tabsAtWork } from '@tests/unit/tab-work';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import z from 'zod';

import type { AccountLimits } from '@shared/cat21/agent-limits';
import { CONNECTED_SITES_KEY } from '@shared/connected-sites';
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
/** The last account the search for transactions finds. */
const search = vi.hoisted(() => ({ result: () => Promise.resolve(0) }));
vi.mock('@app/common/account-restoration/account-restore', () => ({
  recurseAccountsForActivity: () => search.result(),
}));
/** Runs as the password page asks which page is open, to go on from it. */
const step = vi.hoisted<{ afterSave(): void }>(() => ({ afterSave: () => undefined }));
vi.mock('@app/common/open-page', async importOriginal => {
  const page = await importOriginal<{ openPath(): string }>();
  return {
    ...page,
    openPath() {
      step.afterSave();
      return page.openPath();
    },
  };
});
const told = vi.hoisted<string[]>(() => []);
vi.mock('@app/features/toasts/use-toast', () => ({
  useToast: () => ({
    success: (text: string) => void told.push(text),
    error: (text: string) => void told.push(text),
  }),
}));
vi.mock('@app/common/theme-provider', () => ({
  useThemeSwitcher: () => ({ theme: 'light' }),
  ThemeSwitcherProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@app/features/container/headers/unlock.header', () => ({ UnlockHeader: () => null }));
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers: () => undefined }));
vi.mock('@app/query/bitcoin/clients/bitcoin-client', () => ({ useBitcoinClient: () => null }));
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
const changedText = 'Your wallet was changed in another window.';

// Each wait ends with a state. This only limits it, for a machine that runs many tests at once.
const limit = { timeout: 30_000 };
configure({ asyncUtilTimeout: limit.timeout });

const allTabs = tabsAtWork();
type OnMessage = (message: object, sender: object, answer: () => void) => void;
let browser: ReturnType<typeof browserStorage>;
/** The limits as the service worker reads and writes them. */
let agentLimits: ReturnType<typeof limitsOf>;
let locks: ReturnType<typeof lockManager>;
let listeners: { tab: number; listener: OnMessage }[] = [];
/** The methods of the messages the tabs sent, and the tabs that closed. */
let sent: string[] = [];
let closed: number[] = [];
/** The tabs that asked to be loaded again. */
let reloaded: number[] = [];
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
  connect: () => connectToLimits(agentLimits),
};
beforeEach(() => {
  localStorage.clear();
  browser = browserStorage();
  agentLimits = limitsOf(browser);
  locks = lockManager();
  listeners = [];
  logged.length = 0;
  sent = [];
  closed = [];
  reloaded = [];
  told.length = 0;
  step.afterSave = () => undefined;
  tab = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map(part => String(part) + JSON.stringify(part)).join(' '));
    });
  }
});
afterEach(async () => {
  await endTabs();
  search.result = () => Promise.resolve(0);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => {
  expect(allTabs.tooLate).toEqual([]);
});

/** Until every tab has ended what it began: its steps, and the writing of its state. */
function ended() {
  return waitFor(() => {
    expect([...allTabs.left(), ...locks.asked.slice(0, locks.open)]).toEqual([]);
  });
}
/** Every tab goes, once it has ended its work. What one does after that fails the spec. */
async function endTabs() {
  cleanup();
  browser.local.before.clear();
  await ended();
  allTabs.end();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request(name: string) {
        allTabs.tooLate.push(`a tab asks for ${name}`);
        return Promise.reject(new Error('The tabs are gone'));
      },
    },
  });
  expect(allTabs.tooLate).toEqual([]);
}

/** The notice of an old window stands in place of every page; here it is asked for. */
function Ways({ notice }: { notice: ReactNode }) {
  const navigate = useNavigate();
  const [isNoticeShown, setIsNoticeShown] = useState(false);
  return (
    <>
      <button onClick={() => void navigate(RouteUrls.ViewSecretKey)}>view the words</button>
      <button onClick={() => void navigate(RouteUrls.ForgotPassword)}>forgot</button>
      <button onClick={() => void navigate(RouteUrls.SetPassword)}>the password page</button>
      <button onClick={() => setIsNoticeShown(true)}>the notice</button>
      {isNoticeShown && notice}
    </>
  );
}

/**
 * Another tab of the browser: a page and modules of its own, over the one storage. The password
 * page has the field and the button of the notice too, so it is there only for who asks for it.
 */
async function openWindow(path: string, { hasPasswordPage = false } = {}) {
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
  vi.doMock('@app/common/reload-window', () => ({ reloadWindow: () => void reloaded.push(own) }));
  const { storage } = await import('@shared/storage/storage-driver');
  const work = allTabs.open({ name: `tab ${own}`, storage });
  const { persistor, store } = await import('@app/store');
  const { storedPartOf } = await import('@shared/storage/redux-persist');
  work.follow({ store, persistor, storedPartOf: state => storedPartOf({ ...state }) });
  const { stateAtStart } = await import('@shared/storage/wallet-of-window');
  await vi.waitFor(() => expect(stateAtStart()).not.toBe('reading'), limit);
  if (stateAtStart() === 'damaged') work.hasNoState();
  else await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true), limit);
  const { StoredState } = await import('@app/features/container/stored-state');
  const { useCurrentAccountNativeSegwitAddressIndexZero } = await import(
    '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
  );
  const { Unlock } = await import('@app/pages/unlock');
  const { OnboardingGate } = await import('@app/routes/onboarding-gate');
  const { AccountGate } = await import('@app/routes/account-gate');
  const { useOnSignOut } = await import('@app/routes/hooks/use-on-sign-out');
  const { useOnWalletLock } = await import('@app/routes/hooks/use-on-wallet-lock');
  const { useOnChangeAccount } = await import('@app/routes/hooks/use-on-change-account');
  const { closeWithLocked, closeWithRemoved } = await import('@app/common/close-with-wallet');
  const { followAccountSwitch } = await import('@app/common/follow-account-switch');
  const { useCreateAccount } = await import('@app/common/hooks/account/use-create-account');
  const { useKeyActions } = await import('@app/common/hooks/use-key-actions');
  const { useSaveAgentPolicyFor } = await import('@app/store/agent-policy/agent-policy.hooks');
  const { OldWindow } = await import('@app/features/container/old-window');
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
  let saveLimits: ReturnType<typeof useSaveAgentPolicyFor> | null = null;
  function Tab({ children }: { children: ReactNode }) {
    useOnWalletLock(walletId => void closeWithLocked(walletId));
    useOnSignOut(walletId => void closeWithRemoved(walletId));
    useOnChangeAccount(followAccountSwitch);
    actions = useKeyActions();
    create = useCreateAccount();
    saveLimits = useSaveAgentPolicyFor();
    return <div data-testid="tab">{children}</div>;
  }
  function Address() {
    return <p data-testid="address">{useCurrentAccountNativeSegwitAddressIndexZero()}</p>;
  }
  function gated(page: ReactNode, isForRestored = false) {
    return <OnboardingGate isForRestored={isForRestored}>{page}</OnboardingGate>;
  }
  const passwordPage = (
    <>
      <p>asks for the password</p>
      {hasPasswordPage && <Unlock />}
    </>
  );
  const { container } = render(
    <Provider store={store}>
      <StoredState>
        <MemoryRouter initialEntries={[path]}>
          <Tab>
            <Ways notice={<OldWindow>{null}</OldWindow>} />
            <Routes>
              <Route path={RouteUrls.Onboarding} element={gated(<WelcomePage />)} />
              <Route path={RouteUrls.BackUpSecretKey} element={gated(<BackUpSecretKeyPage />)} />
              <Route path={RouteUrls.SetPassword} element={gated(<SetPasswordPage />, true)} />
              <Route path={RouteUrls.SignIn} element={gated(<SignIn />)} />
              <Route path={RouteUrls.ForgotPassword} element={<ForgotPassword />} />
              <Route path={RouteUrls.Unlock} element={passwordPage} />
              <Route path={RouteUrls.ViewSecretKey} element={<ViewSecretKey />} />
              <Route
                path={RouteUrls.Home}
                element={
                  <AccountGate>
                    <p>the wallet</p>
                    <Address />
                  </AccountGate>
                }
              />
            </Routes>
          </Tab>
        </MemoryRouter>
      </StoredState>
    </Provider>
  );
  view = within(container);
  // A tab stores its state once as it starts.
  await waitFor(() => expect(work.left()).toEqual([]));
  return {
    view,
    tab,
    store,
    writes: work.writes,
    workers,
    signOut: async () => actions?.signOut(),
    createAccount: async () => create?.(),
    switchTo: (accountIndex: number) =>
      actions?.switchAccount({
        fingerprint: store.getState().softwareKeys.ids[0],
        accountIndex,
      }),
    saveLimits: (...asked: Parameters<ReturnType<typeof useSaveAgentPolicyFor>>) =>
      saveLimits?.(...asked),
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
  const way = view.queryByRole('button', { name: 'Show Secret Key' });
  if (way) fireEvent.click(way);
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
/** Until this tab shows the page, with everything done that led to it. */
async function arrivesAt(page: string) {
  await waitFor(() => expect(where()).toBe(page));
  await ended();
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
/** Until the page has looked at what is stored and says what comes next. */
async function paste(words: string) {
  const input = await view.findByTestId('mnemonic-input-1');
  input.focus();
  fireEvent.paste(input, { clipboardData: { getData: () => words } });
  await waitFor(() => {
    const isAsking = view.queryByText('Remove and restore') !== null;
    const isTold = [thereText, changedText].some(text => view.queryByText(text) !== null);
    expect(isAsking || isTold || where() === 'set password page').toBe(true);
  });
  await ended();
}
/** The question before another wallet takes the place of the stored one, answered with yes. */
function goOn() {
  for (const box of view.getAllByRole('checkbox')) fireEvent.click(box);
  fireEvent.click(view.getByRole('button', { name: 'Remove and restore' }));
}
/** As text, whatever the order of the entries. */
function sorted(value: unknown) {
  return JSON.stringify(value, (_, part: unknown) =>
    typeof part === 'object' && part !== null && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b)))
      : part
  );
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
/** Until the password is checked and the page says so. */
async function isChecked() {
  await ended();
  await waitFor(() => {
    const button = view.queryByTestId(SettingsSelectors.UnlockWalletBtn);
    expect(button?.getAttribute('aria-busy')).not.toBe('true');
  });
}
function clickUnlock() {
  fireEvent.click(view.getByTestId(SettingsSelectors.UnlockWalletBtn));
  return isChecked();
}
/** After a restart of the browser: the page of the Secret Key once the password is checked. */
async function openStoredWords(password: string) {
  await endTabs();
  browser = browserStorage({ local: browser.local.all() });
  listeners = [];
  await openWindow(RouteUrls.ViewSecretKey);
  answerAtOnce();
  fireEvent.change(view.getByTestId(SettingsSelectors.EnterPasswordInput), {
    target: { value: password },
  });
  await clickUnlock();
}
/** The page asks first whether the wallet was locked meanwhile. */
async function storedWordsShown() {
  fireEvent.click(view.getByTestId(SettingsSelectors.ShowSecretKeyBtn));
  await view.findByText('Hide key');
  return wordsShown();
}
/** After a restart of the browser: the words the password opens, or what the page says. */
async function opens(password: string) {
  await openStoredWords(password);
  if (has(SettingsSelectors.ShowSecretKeyBtn)) return storedWordsShown();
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
  await arrivesAt('wallet');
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
    await arrivesAt('wallet');
    expect(await opens(second)).toContain('The password you entered is invalid');
    expect(await opens(first)).toBe(words);
  });

  it('and asks for its password when the browser session did not take the key', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    browser.session.before.set('set', () => Promise.reject(new Error('no session')));
    answerAtOnce();
    await setPassword(first);
    await arrivesAt('unlock page');
    expect(walletsStored()).toBe(1);
    expect(await opens(first)).toBe(words);
  });

  it('and is told as stored when the page after it does not open', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    const fail = vi.fn(() => {
      throw new Error(`no page with ${words}`);
    });
    step.afterSave = fail;
    answerAtOnce();
    await setPassword(first);
    await arrivesAt('wallet');
    expect(fail).toHaveBeenCalledTimes(1);
    expect(walletsStored()).toBe(1);
    expect(view.queryByRole('alert')).toBeNull();
    expect(logged.join('\n')).toContain('The page after a saved wallet did not open');
    expect(logged.join('\n')).not.toContain(words);
    expect(await opens(first)).toBe(words);
  });

  it('and is told as stored when the step right after the write fails', async () => {
    const clear = vi.fn(() => {
      throw new Error('no local storage');
    });
    vi.doMock('@app/common/store-utils', () => ({
      partiallyClearLocalStorage: clear,
      matchLocalStorageToWallet: () => undefined,
    }));
    onTestFinished(() => vi.doUnmock('@app/common/store-utils'));
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    answerAtOnce();
    await setPassword(first);
    await arrivesAt('wallet');
    expect(clear).toHaveBeenCalledTimes(1);
    expect(walletsStored()).toBe(1);
    expect(view.queryByRole('alert')).toBeNull();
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

  /** The step went to its end, and stored nothing there. */
  async function isRefused() {
    await waitFor(() => expect(logged.join('\n')).toContain('The wallet was not saved'));
  }

  it('so nothing is stored for words whose page was left before', async () => {
    const words = await leaveForNewWords();
    answerAtOnce();
    await isRefused();
    await ended();
    expect(walletsStored()).toBe(0);
    expect(where()).toBe('words page');
    expect(wordsShown()).toBe(words);
  });

  it('so nothing is stored either when the page alone was left, and the words are the same', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    await setPassword(first);
    await derivationAt(0);
    goBack();
    answerAtOnce();
    await isRefused();
    await ended();
    expect(walletsStored()).toBe(0);
    expect(wordsShown()).toBe(words);
  });

  it('so nothing is stored when the window holds other words by then', async () => {
    const { store } = await openWindow(RouteUrls.Onboarding);
    await toWords();
    await setPassword(first);
    await derivationAt(0);
    const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
    act(() => {
      store.dispatch(inMemoryKeyActions.forgetWalletKeys());
      store.dispatch(inMemoryKeyActions.generateWalletKey(otherWords));
    });
    answerAtOnce();
    await view.findByRole('alert');
    await ended();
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
    // The key that opens the first one again, before it would be stored.
    (await derivationAt(2)).end();
    // The other try still waits for its derivation.
    await isRefused();
    expect(walletsStored()).toBe(0);
    answerAtOnce();
    await arrivesAt('wallet');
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
    await arrivesAt('wallet');
    expect(await opens(first)).toBe(words);
  });

  it('in the tab that was first, when two tabs save in the same moment', async () => {
    const one = { ...(await openWindow(RouteUrls.Onboarding)), words: await toWords() };
    await setPassword(first);
    const ofOne = await derivationAt(0);
    const two = { ...(await openWindow(RouteUrls.Onboarding)), words: await toWords() };
    await setPassword(second);
    await derivationAt(0);
    ofOne.end();
    answerAtOnce();
    await waitFor(() => {
      const ends = [one, two].map(({ view: page }) => [
        page.queryAllByText('the wallet').length,
        page.queryAllByRole('alert').length,
      ]);
      // One shows its wallet, the other one why it stored none.
      expect(ends.sort()).toEqual([
        [0, 1],
        [1, 0],
      ]);
    });
    await ended();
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

  it.each(['a new one', 'one in place of another'])(
    'and the state its tab stores after it is the same, for %s',
    async what => {
      if (what === 'a new one') {
        await openWindow(RouteUrls.Onboarding);
        await toWords();
        fireEvent.click(view.getByTestId(OnboardingSelectors.BackUpSecretKeyBtn));
      } else {
        // The end of the search is a write of its own, after the ones compared here.
        search.result = () => new Promise<number>(() => undefined);
        await twoTabsAndAWallet();
        fireEvent.click(view.getByText('forgot'));
        await paste(otherWords);
        goOn();
      }
      const writesBefore = browser.local.writes.length;
      /** All of the local storage as each write finds it. */
      const found: string[] = [];
      browser.local.before.set('set', () => void found.push(sorted(browser.local.all())));
      answerAtOnce();
      await submit(second);
      await arrivesAt('wallet');
      const written = browser.local.writes.slice(writesBefore);
      expect(written.map(walletsIn)).toEqual([1, 1]);
      // The write that stores the wallet changes the storage, and the next one does not.
      expect(found[1]).not.toBe(found[0]);
      expect(sorted(browser.local.all())).toBe(found[1]);
    }
  );

  it('when a new wallet was begun and then another Secret Key entered', async () => {
    await openWindow(RouteUrls.Onboarding);
    await toWords();
    goBack();
    fireEvent.click(await view.findByTestId(OnboardingSelectors.SignInLink));
    await paste(otherWords);
    answerAtOnce();
    await submit(first);
    await arrivesAt('wallet');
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
    await arrivesAt('wallet');
    expect(await opens(first)).toBe(words);
  });

  it('after a sign-out in the same window', async () => {
    const mine = await openWindow(RouteUrls.Onboarding);
    await toWords();
    answerAtOnce();
    await setPassword(first);
    await arrivesAt('wallet');
    await act(() => mine.signOut());
    await ended();
    expect(walletsStored()).toBe(0);
    const words = await toWords();
    answerAtOnce();
    await setPassword(second);
    await arrivesAt('wallet');
    expect(await opens(second)).toBe(words);
  });

  it('and neither they nor the password nor a key is logged when the storage fails', async () => {
    await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    browser.local.before.set('set', () => Promise.reject(new Error(`no room for ${words}`)));
    await setPassword(first);
    const key = 'ab'.repeat(48);
    // The one it is encrypted with, and the one that opens it again.
    (await derivationAt(0)).end(key);
    (await derivationAt(1)).end(key);
    await view.findByRole('alert');
    await ended();
    expect(view.getByRole('alert').textContent).toContain('The wallet could not be saved.');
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
    await arrivesAt('wallet');
    expect(await opens(first)).toBe(words);
  });
});

function walletsIn(write: Record<string, unknown> | undefined) {
  const parsed = storedSchema.safeParse(write?.['persist:root']);
  return parsed.success ? parsed.data.softwareKeys.ids.length : 0;
}

describe('the backup button is ready once the Secret Key was shown', { timeout: 60_000 }, () => {
  function backupButton() {
    return view.getByTestId<HTMLButtonElement>(OnboardingSelectors.BackUpSecretKeyBtn);
  }

  it('and the page for the password follows it: a second new wallet', async () => {
    await openWindow(RouteUrls.Onboarding);
    const begunFirst = await toWords();
    goBack();
    fireEvent.click(await view.findByTestId(OnboardingSelectors.SignUpBtn));
    await waitFor(() => expect(where()).toBe('words page'));
    expect(backupButton().disabled).toBe(true);
    fireEvent.click(backupButton());
    expect(where()).toBe('words page');
    const words = wordsShown();
    expect(words).not.toBe(begunFirst);
    answerAtOnce();
    await setPassword(first);
    await arrivesAt('wallet');
    expect(await opens(first)).toBe(words);
  });

  it.each([RouteUrls.BackUpSecretKey, RouteUrls.SetPassword])(
    'and the page for the password follows it: a page loaded again at %s',
    async path => {
      await openWindow(RouteUrls.Onboarding);
      const begunFirst = await toWords();
      fireEvent.click(backupButton());
      await waitFor(() => expect(where()).toBe('set password page'));
      await openWindow(path);
      await arrivesAt('start page');
      fireEvent.click(view.getByTestId(OnboardingSelectors.SignUpBtn));
      await waitFor(() => expect(where()).toBe('words page'));
      expect(backupButton().disabled).toBe(true);
      const words = wordsShown();
      expect(words).not.toBe(begunFirst);
      expect(backupButton().disabled).toBe(false);
      expect(walletsStored()).toBe(0);
    }
  );

  it('and the page for the password follows it: a page opened by its address', async () => {
    await openWindow(RouteUrls.Onboarding);
    await toWords();
    fireEvent.click(backupButton());
    await waitFor(() => expect(where()).toBe('set password page'));
    goBack();
    await waitFor(() => expect(where()).toBe('words page'));
    goBack();
    fireEvent.click(await view.findByTestId(OnboardingSelectors.SignUpBtn));
    await waitFor(() => expect(where()).toBe('words page'));
    fireEvent.click(view.getByText('the password page'));
    await ended();
    expect(where()).toBe('words page');
    expect(backupButton().disabled).toBe(true);
    const words = wordsShown();
    answerAtOnce();
    await setPassword(first);
    await arrivesAt('wallet');
    expect(await opens(first)).toBe(words);
  });

  it.each([SettingsSelectors.ShowSecretKeyBtn, SettingsSelectors.CopyKeyToClipboardBtn])(
    'so a stored wallet is not called backed up while its words are hidden: %s',
    async button => {
      // jsdom has none.
      Object.defineProperty(document, 'execCommand', { configurable: true, value: () => true });
      await openWindow(RouteUrls.Onboarding);
      await toWords();
      answerAtOnce();
      await setPassword(first);
      await arrivesAt('wallet');
      await openStoredWords(first);
      expect(backupButton().disabled).toBe(true);
      fireEvent.click(view.getByTestId(button));
      await waitFor(() => expect(backupButton().disabled).toBe(false));
    }
  );

  it('and the page for the password keeps to the words it opened with', async () => {
    const { store } = await openWindow(RouteUrls.Onboarding);
    await toWords();
    fireEvent.click(backupButton());
    await waitFor(() => expect(where()).toBe('set password page'));
    const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
    act(() => {
      store.dispatch(inMemoryKeyActions.forgetWalletKeys());
      store.dispatch(inMemoryKeyActions.generateWalletKey(otherWords));
    });
    answerAtOnce();
    await submit(first);
    await view.findByRole('alert');
    await ended();
    expect(walletsStored()).toBe(0);
  });
});

describe('a stored wallet stays', { timeout: 60_000 }, () => {
  it('when a tab opened earlier begins a new one', async () => {
    const { older, mine, words } = await twoTabsAndAWallet();
    const before = stored();
    goTo(older);
    fireEvent.click(view.getByTestId(OnboardingSelectors.SignUpBtn));
    await view.findByRole('alert');
    await ended();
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
    await ended();
    expect(logged.join('\n')).toContain('The state of this window was not stored');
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
    // The window holds the entered words no longer than their page is shown.
    await waitFor(() => expect(phraseToRestore()).toBeNull());
    await ended();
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
      await derivationAt(0);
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
      answerAtOnce();
      await waitFor(() => expect(logged.join('\n')).toContain('The wallet was not saved'));
      await ended();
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
    await arrivesAt('wallet');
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
    await arrivesAt('wallet');
    const before = stored();

    goTo(mine);
    await submit(second);
    await view.findByRole('alert');
    await ended();
    expect(view.getByRole('alert').textContent).toContain('was not saved in this browser');
    expect(stored()).toEqual(before);
    expect(wordsShown()).toBe(otherWords);
    // Entered again, it is not taken either: this tab is no longer one of the stored wallet.
    fireEvent.click(view.getByText('forgot'));
    await paste(otherWords);
    expect(await view.findByText(changedText)).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Remove and restore' })).toBeNull();
    expect(stored()).toEqual(before);
    goTo(next);
    expect(await opens(third)).toBe(lastWords);
  });
});

/** What a tab whose wallet is not the stored one shows of its Secret Key by the password. */
async function viewWords(password: string) {
  fireEvent.click(view.getByText('the notice'));
  fireEvent.click(await view.findByRole('button', { name: 'View Secret Key' }));
  fireEvent.change(await view.findByLabelText('Enter your password'), {
    target: { value: password },
  });
  answerAtOnce();
  fireEvent.click(view.getByRole('button', { name: 'Continue' }));
  fireEvent.click(await view.findByRole('button', { name: 'Show key' }));
  return wordsShown();
}
/** The wallet with the first password in one tab, another one with the second stored in its place. */
async function twoTabsWithTwoWallets() {
  const { mine, words } = await twoTabsAndAWallet();
  await act(() => mine.createAccount());
  await ended();
  const other = await openSame(RouteUrls.Home);
  const same = await openSame(RouteUrls.Home);
  goTo(mine);
  fireEvent.click(view.getByText('forgot'));
  await paste(otherWords);
  goOn();
  // Each tab that opens holds the derivations again.
  answerAtOnce();
  await submit(second);
  await arrivesAt('wallet');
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
    await waitFor(() => expect(sent).toContain('AccountChanged'));
    await ended();
  }

  it('leaves the words on the screen', async () => {
    const older = await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    const mine = await openWindow(RouteUrls.Onboarding);
    await toWords();
    answerAtOnce();
    await setPassword(first);
    await arrivesAt('wallet');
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
    await ended();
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
    await ended();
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

describe('an account chosen in a tab that showed it already', { timeout: 60_000 }, () => {
  it('is the stored one, whatever a tab that is closed now made active meanwhile', async () => {
    const { mine } = await twoTabsAndAWallet();
    const older = await openSame(RouteUrls.Home);
    await act(() => mine.createAccount());
    await ended();
    expect(stored()).toMatchObject({ active: { account: { accountIndex: 1 } } });
    expect(older.store.getState().active.account?.accountIndex).toBe(0);
    // The tab that made it is closed: an open one would follow the choice and store it itself.
    listeners = [];
    goTo(older);
    act(() => void older.switchTo(0));
    await ended();
    expect(stored()).toMatchObject({ active: { account: { accountIndex: 0 } } });
  });
});

describe('an account made in a tab with another wallet than the stored one', () => {
  it('is not told as created, and the tab does not show it', { timeout: 60_000 }, async () => {
    const { other, words } = await twoTabsWithTwoWallets();
    goTo(other);
    // It has the keys for a new account, as after an unlock before the other wallet was stored.
    const [fingerprint] = other.store.getState().softwareKeys.ids;
    const unlocked = [{ fingerprint, secretKey: words }];
    act(() => void other.store.dispatch({ type: 'inMemoryKey/setWalletKeys', payload: unlocked }));
    const before = stored();
    const { account } = other.store.getState().active;
    if (!account) throw new Error('The tab has no account');
    told.length = 0;
    logged.length = 0;
    await act(() => other.createAccount());
    expect(logged.join('\n')).toContain('The state of this window was not stored');
    expect(told).toEqual(['Error creating account.']);
    expect(other.store.getState().active.account).toEqual(account);
    expect(other.store.getState().chains.stx[account.fingerprint].highestAccountIndex).toBe(1);
    expect(stored()).toEqual(before);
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
    await arrivesAt('wallet');
    const before = stored();
    goTo(older);
    await setPassword(second);
    await view.findByRole('alert');
    await ended();
    expect(where()).toBe('set password page');
    expect(older.store.getState().softwareKeys.ids).toEqual([]);
    expect(older.store.getState().wallets.ids).toEqual([]);
    expect(stored()).toEqual(before);
    expect(mine.store.getState().softwareKeys.ids).toHaveLength(1);
  });
});

describe('a lock or a removal in another tab', { timeout: 60_000 }, () => {
  async function lockIn(from: Tab) {
    goTo(from);
    const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
    sent = [];
    act(() => void from.store.dispatch(inMemoryKeyActions.lockWallet()));
    return inMemoryKeyActions.lockWallet.type;
  }
  /** The window of the stored wallet tells the others of its lock. */
  async function lock(from: Tab) {
    const type = await lockIn(from);
    await waitFor(() => expect(sent).toContain(type));
    await ended();
  }
  /** A window with another wallet than the stored one tells nobody. */
  async function lockOld(from: Tab) {
    await lockIn(from);
    await ended();
    expect(sent).toEqual([]);
  }
  async function remove(from: Tab) {
    goTo(from);
    await act(() => from.signOut());
    await ended();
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
    await lockOld(same);
    expect(closed).toEqual([]);
    goTo(other);
    expect(await viewWords(first)).toBe(words);
    // The other way round: a tab whose wallet is not the stored one closes none.
    const newer = await openSame(RouteUrls.Home);
    await lockOld(other);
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
    await derivationAt(0);
    expect(sent).toContain('inMemoryKey/generateWalletKey');
    expect(sent).not.toContain(resetWallet.type);
    expect(walletsStored()).toBe(0);
    answerAtOnce();
    await arrivesAt('wallet');
    expect(walletsStored()).toBe(1);
    expect(sent).toContain(resetWallet.type);
  });
});

describe('a wallet that was removed in another tab', { timeout: 60_000 }, () => {
  const connectedSite = 'https://cats.example';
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
    const [fingerprint] = mine.store.getState().softwareKeys.ids;
    const lastConnected = '2026-01-01T00:00:00.000Z';
    const site = { origin: connectedSite, fingerprint, accountIndex: 0, lastConnected };
    await browser.local.put({ [CONNECTED_SITES_KEY]: [site] });
    const parts = ownParts();
    expect(partsStored(parts)).toEqual(parts);
    return { maker: mine, parts };
  }
  async function removeIn(remover: Tab) {
    goTo(remover);
    await act(() => remover.signOut());
    await ended();
  }
  /** A setting that has nothing to do with the wallet, switched, and its write asked for. */
  async function switchSetting({ store, writes }: Tab, isHeld = false) {
    const isOn = store.getState().settings.isNotificationsEnabled;
    const before = writes.length;
    act(() => void store.dispatch({ type: 'settings/toggleNotificationsEnabled' }));
    await waitFor(() => expect(writes).toHaveLength(before + 1));
    // A removal that holds the lock keeps the write from its end.
    if (!isHeld) await ended();
    expect(store.getState().settings.isNotificationsEnabled).toBe(!isOn);
    expect(store.getState().softwareKeys.ids).toHaveLength(1);
    expect(store.getState().wallets.ids).toHaveLength(1);
    expect(writes.slice(before)).toEqual([isHeld ? 'open' : 'refused']);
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
      const isReleased = new Promise<void>(resolve => void release.push(resolve));
      const remove = vi.fn(() => isReleased);
      browser.local.before.set('remove', remove);
      goTo(remover);
      const removal = remover.signOut();
      await waitFor(() => expect(remove).toHaveBeenCalled());
      expect(partsStored(parts)).toEqual(parts);
      await switchSetting(maker, true);
      async function switchIt() {
        browser.local.before.delete('remove');
        release.forEach(run => run());
        await act(() => removal);
        await ended();
        expect(maker.writes.at(-1)).toBe('refused');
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
      await arrivesAt('wallet');
      expect(walletsStored()).toBe(1);
      const before = JSON.stringify(browser.local.all());
      const { softwareKeys } = secretsSchema.parse(stored());
      await switchSetting(older);
      // The id, the salt and the encrypted Secret Key, and everything else.
      expect(secretsSchema.parse(stored()).softwareKeys).toEqual(softwareKeys);
      expect(JSON.stringify(browser.local.all())).toBe(before);
      expect(partsStored(parts)).toEqual([]);
      expect(await opens(second)).toBe(words);
    }
  );
});

describe('a tab with words that are stored nowhere', { timeout: 60_000 }, () => {
  it('stays open when a wallet is stored and removed in another one, shows them, and stores none', async () => {
    const older = await openWindow(RouteUrls.Onboarding);
    const words = await toWords();
    const mine = await openWindow(RouteUrls.Onboarding);
    await toWords();
    answerAtOnce();
    await setPassword(first);
    await arrivesAt('wallet');
    expect(walletsStored()).toBe(1);
    await act(() => mine.signOut());
    await ended();
    expect(walletsStored()).toBe(0);
    expect(closed).toEqual([]);
    const before = browser.local.all();
    goTo(older);
    expect(wordsShown()).toBe(words);
    await setPassword(second);
    await view.findByRole('alert');
    await ended();
    expect(where()).toBe('set password page');
    expect(view.getByRole('alert').textContent).toContain(
      'Your wallet was changed in another window. This Secret Key was not saved in this browser.'
    );
    expect(view.queryByTestId(OnboardingSelectors.SecretKey)).toBeNull();
    expect(wordsShown()).toBe(words);
    expect(browser.local.all()).toEqual(before);
    expect(closed).toEqual([]);
  });
});

const limits: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
describe('the limits of an agent', { timeout: 60_000 }, () => {
  function save(
    { store, saveLimits }: Tab,
    isEnabled: boolean,
    openedWith: AccountLimits = isEnabled ? 'none' : limits
  ) {
    const accountId = `${store.getState().softwareKeys.ids[0]}:0`;
    return act(() => saveLimits(accountId, { ...limits, enabled: isEnabled }, openedWith));
  }
  async function storedModes() {
    const { accounts } = await agentLimits.read();
    return Object.values(accounts).map(stored => typeof stored === 'object' && stored.enabled);
  }

  it('are stored from each window of the wallet, agent mode turned off too', async () => {
    const { mine } = await twoTabsAndAWallet();
    const other = await openSame(RouteUrls.Home);
    expect(await save(mine, true)).toEqual({ outcome: 'stored' });
    expect(await storedModes()).toEqual([true]);
    expect(await save(other, false)).toEqual({ outcome: 'stored' });
    expect(await storedModes()).toEqual([false]);
  });

  it('are told as not saved in a window whose wallet is not the stored one', async () => {
    const { mine } = await twoTabsAndAWallet();
    const other = await openSame(RouteUrls.ForgotPassword);
    answerAtOnce();
    await paste(otherWords);
    goOn();
    await submit(second);
    await arrivesAt('wallet');
    const before = stored();
    const limitsBefore = await agentLimits.read();
    expect(walletsShown(other)).toEqual(idsStored());
    expect(walletsShown(mine)).not.toEqual(walletsShown(other));
    goTo(other);
    expect(await save(mine, true)).toEqual({ outcome: 'agent-mode-stays-off' });
    expect(await save(mine, false, 'none')).toEqual({
      outcome: 'agent-mode-stays-off',
    });
    expect(stored()).toEqual(before);
    expect(await agentLimits.read()).toEqual(limitsBefore);
  });

  it('of a window from before the same Secret Key was stored again are not saved either', async () => {
    const { mine, words } = await twoTabsAndAWallet();
    const other = await openSame(RouteUrls.ForgotPassword);
    const { ids } = storedSchema.parse(stored()).softwareKeys;
    answerAtOnce();
    // The same words, so the page doesn't ask before it goes on.
    await paste(words);
    await submit(second);
    await arrivesAt('wallet');
    // The same account, so the limits of the old window would be the ones that count.
    expect(storedSchema.parse(stored()).softwareKeys.ids).toEqual(ids);
    const limitsBefore = await agentLimits.read();
    expect(limitsBefore.accounts).toEqual({});
    expect(await save(mine, false)).toEqual({ outcome: 'agent-mode-not-checked' });
    expect(await save(mine, false, 'none')).toEqual({ outcome: 'agent-mode-stays-off' });
    expect(await agentLimits.read()).toEqual(limitsBefore);
    // The new window saves its own.
    goTo(other);
    expect(await save(other, false, 'none')).toEqual({ outcome: 'stored' });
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
  function switchSetting({ store }: Tab) {
    act(() => void store.dispatch({ type: 'settings/toggleNotificationsEnabled' }));
  }
  /** Two locked windows of a wallet that is stored under the fingerprint 0. */
  async function twoTabsUnderNoName() {
    const { words } = await twoTabsAndAWallet();
    // Of the two tabs that made the wallet, whose writes have ended.
    logged.length = 0;
    const named = JSON.stringify(stored());
    const { ids } = storedSchema.parse(stored()).softwareKeys;
    await browser.local.put({
      'persist:root': JSON.parse(named.replaceAll(ids[0], '00000000')),
    });
    await browser.chromeStorage.session.remove(['encryptionKey', 'unlocked', 'unlock-id']);
    const other = await openSame(RouteUrls.Home);
    const mine = await openWindow(RouteUrls.Home);
    return { words, ids, other, mine };
  }

  let write = Promise.withResolvers<void>();
  // A write that is still held would hang the tests after this one.
  afterEach(() => write.resolve());

  it.each([
    // The state of the other one waits, behind the state of the one that names it.
    ['the one that names it', 2],
    // The one that names it has two turns: its state, and the key of its session.
    ['the other one', 3],
  ])('both store when they write in the same moment, first %s', async (before, turns) => {
    const { words, ids, other, mine } = await twoTabsUnderNoName();
    write = Promise.withResolvers<void>();
    const isWriting = vi.fn(() => write.promise);
    browser.local.before.set('set', isWriting);
    const steps = [() => unlock(mine, first), () => Promise.resolve(switchSetting(other))];
    if (before === 'the other one') steps.reverse();
    await steps[0]();
    await waitFor(() => expect(isWriting).toHaveBeenCalledTimes(1));
    const second = steps[1]();
    // The second one waits for its turn while the first one writes.
    await waitFor(() => expect(locks.open).toBe(turns));
    write.resolve();
    await second;
    await ended();
    expect(isWriting).toHaveBeenCalledTimes(2);
    expect(walletsShown(mine)).toEqual(ids);
    expect(walletsShown(other)).toEqual(['00000000']);
    switchSetting(mine);
    await ended();
    switchSetting(other);
    await ended();
    expect(isWriting).toHaveBeenCalledTimes(4);
    expect(logged.join('\n')).not.toContain('was not stored');
    expect(await opens(first)).toBe(words);
  });

  it('a fingerprint the older one stored over the corrected one is corrected by the next unlock', async () => {
    const { words, ids, other, mine } = await twoTabsUnderNoName();
    await unlock(mine, first);
    await ended();
    expect(storedSchema.parse(stored()).softwareKeys.ids).toEqual(ids);
    const { stxChainSlice } = await import('@app/store/chains/stx-chain.slice');
    const { userSwitchesAccount } = await import('@app/store/active/active.slice');
    const older = { fingerprint: '00000000', accountIndex: 1 };
    act(() => {
      other.store.dispatch(
        stxChainSlice.actions.createNewAccount({ fingerprint: '00000000', descriptor: '' })
      );
      other.store.dispatch(userSwitchesAccount(older));
    });
    await ended();
    // The state of one window as a whole: its accounts and its active one go by one fingerprint.
    expect(stored()).toMatchObject({
      softwareKeys: { ids: ['00000000'] },
      wallets: { ids: ['00000000'] },
      chains: { stx: { '00000000': { highestAccountIndex: 1 } } },
      active: { account: older },
    });

    await browser.chromeStorage.session.remove(['encryptionKey', 'unlocked', 'unlock-id']);
    await unlock(await openWindow(RouteUrls.Home), first);
    await ended();
    expect(stored()).toMatchObject({
      softwareKeys: { ids },
      wallets: { ids },
      chains: { stx: { [ids[0]]: { highestAccountIndex: 1 } } },
      active: { account: { fingerprint: ids[0], accountIndex: 1 } },
    });
    expect(await opens(first)).toBe(words);
  });

  it('both go on storing once one of them has unlocked it and named it by its words', async () => {
    const { words, ids, other, mine } = await twoTabsUnderNoName();
    await unlock(mine, first);
    await ended();
    expect(storedSchema.parse(stored()).softwareKeys.ids).toEqual(ids);

    const was = keysSchema.parse(stored()).settings.isNotificationsEnabled;
    switchSetting(other);
    await ended();
    expect(keysSchema.parse(stored()).settings.isNotificationsEnabled).toBe(!was);
    switchSetting(mine);
    await ended();
    expect(logged.join('\n')).not.toContain('was not stored');
    expect(await opens(first)).toBe(words);
  });
});

describe('an unlock while a write of the storage does not end', { timeout: 60_000 }, () => {
  it.each(['local', 'session'] as const)(
    'calls a wrong password invalid, whatever the storage does: %s',
    async area => {
      await twoTabsAndAWallet();
      await endTabs();
      browser = browserStorage({ local: browser.local.all() });
      listeners = [];
      const other = await openWindow(RouteUrls.Home);
      await openWindow(RouteUrls.ViewSecretKey);
      const write = Promise.withResolvers<void>();
      const isWriting = vi.fn(() => write.promise);
      browser[area].before.set('set', isWriting);
      if (area === 'local') {
        act(() => void other.store.dispatch({ type: 'settings/toggleNotificationsEnabled' }));
        await waitFor(() => expect(isWriting).toHaveBeenCalledTimes(1));
      }
      answerAtOnce();
      fireEvent.change(view.getByTestId(SettingsSelectors.EnterPasswordInput), {
        target: { value: second },
      });
      const button = view.getByTestId<HTMLButtonElement>(SettingsSelectors.UnlockWalletBtn);
      fireEvent.click(button);
      await view.findByText('The password you entered is invalid');
      expect(view.getByTestId('tab').textContent).not.toContain('This is not about your password');
      expect(button.disabled).toBe(true);
      expect(isWriting).toHaveBeenCalledTimes(area === 'local' ? 1 : 0);
      browser[area].before.clear();
      write.resolve();
      await ended();
    }
  );

  it.each([
    { whose: 'of another window', area: 'local', isKeyThere: false },
    // The write was handed to the browser already, for the wallet that is stored.
    { whose: 'of its own key', area: 'session', isKeyThere: true },
  ] as const)(
    'says so and not that the password is wrong, and opens the wallet the next time: $whose',
    async ({ area, isKeyThere }) => {
      const { walletIdOf } = await import('@shared/storage/wallet-of-window');
      const { words } = await twoTabsAndAWallet();
      const before = stored();
      await endTabs();
      browser = browserStorage({ local: browser.local.all() });
      listeners = [];
      const other = await openWindow(RouteUrls.Home);
      const mine = await openWindow(RouteUrls.ViewSecretKey);
      function keyOfSession() {
        return browser.session.all().encryptionKey;
      }
      function keysHere() {
        return Object.keys(mine.store.getState().inMemoryKeys.keys);
      }
      const write = Promise.withResolvers<void>();
      const isWriting = vi.fn(() => write.promise);
      browser[area].before.set('set', isWriting);
      if (area === 'local') {
        act(() => void other.store.dispatch({ type: 'settings/toggleNotificationsEnabled' }));
        await waitFor(() => expect(isWriting).toHaveBeenCalledTimes(1));
      }

      answerAtOnce();
      fireEvent.change(view.getByTestId(SettingsSelectors.EnterPasswordInput), {
        target: { value: first },
      });
      const button = view.getByTestId<HTMLButtonElement>(SettingsSelectors.UnlockWalletBtn);
      fireEvent.click(button);
      expect([button.disabled, button.getAttribute('aria-busy')]).toEqual([true, 'true']);
      await view.findByText('Verifying password…');
      await view.findByText(
        'The wallet could not finish this step. This is not about your password. Do not remove or reset the wallet. Try again.'
      );
      expect(view.getByTestId('tab').textContent).not.toContain('invalid');
      expect(button.disabled).toBe(false);
      expect(isWriting).toHaveBeenCalledTimes(1);
      expect([keyOfSession(), keysHere()]).toEqual([undefined, []]);

      browser[area].before.clear();
      write.resolve();
      await ended();
      // The unlock that gave up writes nothing later.
      expect(keyOfSession() !== undefined).toBe(isKeyThere);
      expect(keysHere()).toEqual([]);
      const landed = keyOfSession() ?? expect.any(String);

      fireEvent.click(button);
      await waitFor(() => expect(has(SettingsSelectors.ShowSecretKeyBtn)).toBe(true));
      await ended();
      expect(await storedWordsShown()).toBe(words);
      // One session, of the stored wallet, with the key that may have been written late.
      expect(browser.session.all()).toMatchObject({
        encryptionKey: landed,
        walletUnlocked: true,
        walletUnlockId: expect.stringMatching(`^${walletIdOf(stored())}:`),
      });
      expect(keysHere()).toEqual(idsStored());
      expect(sorted(Object(stored()).softwareKeys)).toBe(sorted(Object(before).softwareKeys));
    }
  );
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
        b2c3d4e5: { type: 'software', id: 'b2c3d4e5', encryptedSecretKey: 'ab'.repeat(80) },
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
    await endTabs();
    browser = browserStorage({ local: browser.local.all() });
    listeners = [];
    const started = await openWindow(RouteUrls.ViewSecretKey);
    fireEvent.change(view.getByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: first },
    });
    fireEvent.click(view.getByTestId(SettingsSelectors.UnlockWalletBtn));
    await end(started);
    await isChecked();
    return view.getByTestId('tab').textContent;
  }
  function sendAgain() {
    answerAtOnce();
    const button = view.getByTestId<HTMLButtonElement>(SettingsSelectors.UnlockWalletBtn);
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    return isChecked();
  }

  it.each(Object.entries(ends))(
    'is not called invalid when the derivation %s, and opens the wallet the next time',
    async (_, end) => {
      const { words } = await twoTabsAndAWallet();
      const says = await sendInVain(end);
      expect(says).toContain(notChecked);
      expect(says).not.toContain(invalid);
      await sendAgain();
      expect(await storedWordsShown()).toBe(words);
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

describe('a stored Secret Key that is damaged', { timeout: 60_000 }, () => {
  const rootSchema = z
    .object({
      softwareKeys: z
        .object({
          ids: z.array(z.string()),
          entities: z.record(
            z.string(),
            z.object({ encryptedSecretKey: z.string() }).passthrough()
          ),
        })
        .passthrough(),
    })
    .passthrough();
  function addressShown() {
    return view.getByTestId('address').textContent;
  }
  /** After a restart of the browser: a wallet as it was, but for what is left of its key. */
  async function openDamaged(damage: (encryptedSecretKey: string) => string | undefined) {
    const { words } = await twoTabsAndAWallet();
    const address = addressShown();
    expect(address).toMatch(/^bc1q/u);
    await endTabs();
    const root = rootSchema.parse(stored());
    const [id] = root.softwareKeys.ids;
    const key = root.softwareKeys.entities[id];
    const entities = { [id]: { ...key, encryptedSecretKey: damage(key.encryptedSecretKey) } };
    const softwareKeys = { ...root.softwareKeys, entities };
    // As the browser stores it: without an entry that is undefined.
    const damaged = JSON.parse(JSON.stringify({ ...root, softwareKeys }));
    browser = browserStorage({ local: { ...browser.local.all(), 'persist:root': damaged } });
    listeners = [];
    await openWindow(RouteUrls.Home, { hasPasswordPage: true });
    answerAtOnce();
    return { words, address };
  }
  function enterPassword(password: string) {
    fireEvent.change(view.getByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: password },
    });
    return clickUnlock();
  }
  /** The wallet of before, open now and with the new password after a restart. */
  async function isBack({ words, address }: { words: string; address: string | null }) {
    await arrivesAt('wallet');
    expect(addressShown()).toBe(address);
    await endTabs();
    browser = browserStorage({ local: browser.local.all() });
    listeners = [];
    await openWindow(RouteUrls.Home, { hasPasswordPage: true });
    answerAtOnce();
    await arrivesAt('unlock page');
    await enterPassword(second);
    await arrivesAt('wallet');
    expect(addressShown()).toBe(address);
    expect(await opens(second)).toBe(words);
  }

  it('and was cut leads from the password page to the same wallet by its words', async () => {
    const before = await openDamaged(key => key.slice(0, -2));
    await arrivesAt('unlock page');
    await enterPassword(first);
    await view.findByText(
      'Your wallet could not be read. We did not delete it. Close the browser completely and open it again. If this message stays, restore your wallet with your Secret Key.'
    );
    fireEvent.click(view.getByText('Forgot password?'));
    await paste(before.words);
    await submit(second);
    await isBack(before);
  });

  it('and is missing leads from the page that says so to the same wallet by its words', async () => {
    const before = await openDamaged(() => undefined);
    expect(view.getByRole('alert').textContent).toContain('is damaged');
    fireEvent.click(view.getByRole('button', { name: 'Sign out' }));
    // The sheet stands outside the page.
    const sheet = within(document.body);
    fireEvent.click(sheet.getByTestId(SettingsSelectors.SignOutConfirmHasBackupCheckbox));
    fireEvent.click(sheet.getByTestId(SettingsSelectors.SignOutConfirmPasswordDisable));
    const confirm = sheet.getByTestId(SettingsSelectors.BtnSignOutActuallyDeleteWallet);
    await waitFor(() => expect(confirm).toHaveProperty('disabled', false));
    fireEvent.click(confirm);
    await waitFor(() => expect(reloaded).toEqual([tab]));
    await endTabs();
    listeners = [];
    await openWindow(RouteUrls.Home, { hasPasswordPage: true });
    answerAtOnce();
    await arrivesAt('start page');
    fireEvent.click(view.getByTestId(OnboardingSelectors.SignInLink));
    await paste(before.words);
    await submit(second);
    await isBack(before);
  });
});
