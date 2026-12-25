// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: a page shows an address, or asks for one, only of a wallet that this window stored
 *         or read at its start; and the password page leads to the page that was open before
 */
import '@tests/unit/jsdom-bytes';

import { type RouteObject, useLocation } from 'react-router';

import { hexToBytes } from '@noble/hashes/utils';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { answerAtOnce, loadPasswordWorker } from '@tests/unit/password-worker';
import { tabsAtWork } from '@tests/unit/tab-work';
import http from 'node:http';
import https from 'node:https';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BitcoinTx } from '@leather.io/models';

import { InternalMethods } from '@shared/message-types';
import { RouteUrls } from '@shared/route-urls';

interface OpenRouter {
  routes: RouteObject[];
  state: {
    location: { pathname: string; state: unknown; key: string };
    navigation: { state: string };
    initialized: boolean;
  };
  navigate(path: string, options?: { state: unknown; replace?: boolean }): Promise<void>;
  subscribe(listener: (state: OpenRouter['state']) => void): void;
}
// As the builds the browser tests run: no query is asked a second time, and none is stored.
vi.hoisted(() => {
  process.env.WALLET_ENVIRONMENT = 'testing';
});
interface Opened {
  /**
   * The router the newest window uses. React can make another one while it draws an error page,
   * and drops it: no page follows that one.
   */
  router: OpenRouter | null;
  roots: { unmount(): void }[];
  /** Once `openApp` has it. Until then React may draw the app more than once. */
  isOpen: boolean;
  /** The addresses the newest window went to after the one it was opened at, in order. */
  visited: string[];
  /** The path of the page React drew last, which follows the router. */
  drawn: string;
  /** How many entries the history had before the window was opened. */
  entries: number;
}
const opened = vi.hoisted<Opened>(() => ({
  router: null,
  isOpen: false,
  visited: [],
  roots: [],
  drawn: '',
  entries: 0,
}));
vi.mock('react-dom/client', async original => {
  const client = await original<typeof import('react-dom/client')>();
  function createRoot(...parts: Parameters<typeof client.createRoot>) {
    const root = client.createRoot(...parts);
    opened.roots.push(root);
    return root;
  }
  return { ...client, createRoot };
});
vi.mock('@sentry/react', async original => ({
  ...(await original<object>()),
  wrapCreateBrowserRouterV7:
    (create: (...parts: unknown[]) => OpenRouter) =>
    (...parts: unknown[]) => {
      const router = create(...parts);
      if (opened.isOpen) return router;
      opened.router = router;
      opened.visited.length = 0;
      router.subscribe(({ location }) => {
        if (opened.visited.at(-1) !== location.pathname) opened.visited.push(location.pathname);
      });
      return router;
    },
}));
vi.mock('@leather.io/ui/styles', () => ({}));
const reloaded = vi.hoisted(() => ({ from: [''] }));
vi.mock('@app/common/reload-window', () => ({
  reloadWindow: () => void reloaded.from.push(window.location.hash),
}));

/**
 * In place of the dialog for a higher fee: one button over its hook, with a coin that is checked.
 * Named anew for each window, since every window loads its modules anew.
 */
function replaceFeeDialog() {
  vi.doMock('@app/features/dialogs/transaction-action-dialog/hooks/use-bump-check', async () => {
    const { useCurrentAccountNativeSegwitIndexZeroPayer } = await import(
      '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
    );
    function useBumpCheck({ vin }: BitcoinTx) {
      const { payment, keyOrigin } = useCurrentAccountNativeSegwitIndexZeroPayer();
      const inputs = vin.map(({ txid, vout, prevout }) => ({
        txid,
        vout,
        valueSats: prevout.value,
        script: payment.script,
        keyOrigin,
      }));
      const answer = { status: 'allowed', inputs, descendantFeeSats: 0 };
      return { state: answer, check: () => Promise.resolve(answer) };
    }
    return { useBumpCheck };
  });
  vi.doMock(
    '@app/features/dialogs/transaction-action-dialog/hooks/use-replacement-descendants',
    async original => ({
      ...(await original<object>()),
      useReplacementDescendants: () => ({ status: 'known', descendants: [], feeSats: 0 }),
    })
  );
  vi.doMock('@app/features/dialogs/transaction-action-dialog/increase-btc-fee-dialog', async () => {
    const { useBtcIncreaseFee } = await import(
      '@app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee'
    );
    function IncreaseBtcFeeSheet() {
      const { onSubmit } = useBtcIncreaseFee(useLocation().state.btcTx);
      return (
        <button onClick={() => void onSubmit({ feeRate: '10' }, () => '10')}>Raise the fee</button>
      );
    }
    return { IncreaseBtcFeeSheet };
  });
}
function restoreFeeDialog() {
  vi.doUnmock('@app/features/dialogs/transaction-action-dialog/hooks/use-bump-check');
  vi.doUnmock('@app/features/dialogs/transaction-action-dialog/hooks/use-replacement-descendants');
  vi.doUnmock('@app/features/dialogs/transaction-action-dialog/increase-btc-fee-dialog');
}

const password = 'the first passphrase with 9 Words!';
/** BIP39 reference vector. */
const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const otherWords =
  'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
/**
 * Two characters after "bc1q" or "bc1p" are enough, so the start of an address counts too, and so
 * does the start of an extended key. A salt or an encrypted key has hex digits alone, and neither
 * "q" nor "p" is one.
 */
const addressLike = /(?:bc1[qp]|BC1[QP])[a-zA-Z0-9]{2,}|[xz]pub[a-zA-Z0-9]{3,}|\bSP[0-9A-Z]{6,}/gu;
/** A pending transaction, as the activity list hands it to the page that raises its fee. */
const btcTx = {
  txid: '77'.repeat(32),
  version: 2,
  locktime: 0,
  size: 222,
  weight: 561,
  fee: 141,
  status: { confirmed: false },
  vin: [],
  vout: [],
};
// Each wait ends with a state. This only limits it, for a machine that runs many tests at once.
const limit = { timeout: 30_000 };
configure({ asyncUtilTimeout: limit.timeout });

const windows = tabsAtWork();
const crashText = 'The CAT-21 wallet has crashed';

let browser: ReturnType<typeof browserStorage>;
let asked: string[] = [];
/** What went to the service worker, as a message or over a port. */
let messages: string[] = [];
/** Answers a message over a port; the service worker of a test that sets none stays silent. */
let answerPort: (message: unknown, reply: (answer: unknown) => void) => void;
let copied: string[] = [];
/** Whether the windows of the test have `replaceFeeDialog`. */
let isRaising = false;
/** Everything that was in the page at any moment, also what was taken away at once. */
let drawn: string[] = [];
/** Each address whose page gave way to the error page. */
let crashed: string[] = [];
/** Each address whose page closed the window. */
let closing: string[] = [];
let observer: MutationObserver;

function routerOfWindow() {
  return opened.router;
}
/** The page in the address of the window itself. */
function pathOfWindow() {
  return window.location.hash.slice(1).split('?')[0] || '/';
}
function note({ addedNodes, target }: MutationRecord) {
  for (const node of [...addedNodes, target]) {
    // The receive page draws an address in groups of four, which only its text joins.
    const text = node.textContent ?? '';
    drawn.push(text);
    if ('outerHTML' in node) drawn.push(String(node.outerHTML));
    if (text.includes(crashText)) {
      crashed.push(pathOfWindow());
    }
  }
}
function noteWhatIsLeft() {
  observer.takeRecords().forEach(note);
}
function addressesDrawn() {
  noteWhatIsLeft();
  return [...new Set(drawn.flatMap(part => part.match(addressLike) ?? []))];
}
function addressesStored() {
  const all = JSON.stringify([browser.local.all(), browser.session.all()]);
  return [...new Set(all.match(addressLike) ?? [])];
}
function crashedPages() {
  noteWhatIsLeft();
  return [...new Set(crashed)];
}
function refuse(...parts: unknown[]): never {
  asked.push(parts.map(part => (typeof part === 'string' ? part : JSON.stringify(part))).join(' '));
  throw new Error('no network');
}

beforeEach(() => {
  localStorage.clear();
  window.sessionStorage.clear();
  browser = browserStorage();
  asked = [];
  messages = [];
  answerPort = () => undefined;
  isRaising = false;
  copied = [];
  drawn = [];
  crashed = [];
  closing = [];
  reloaded.from = [];
  observer = new MutationObserver(records => records.forEach(note));
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  noteListeners();
  // jsdom would end the whole test with it.
  vi.spyOn(window, 'close').mockImplementation(() => {
    closing.push(pathOfWindow());
  });
  vi.spyOn(http, 'request').mockImplementation(refuse);
  vi.spyOn(https, 'request').mockImplementation(refuse);
  vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(refuse);
});
afterEach(async () => {
  observer.disconnect();
  await closeApp();
  restoreFeeDialog();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => {
  expect(windows.tooLate).toEqual([]);
});

async function wait(ms: number) {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });
}

/** Of the open window: how many of its queries have no answer yet. */
let queries: { isFetching(): number } | null = null;
/** Until the window has ended what it began: going to a page, its queries, its steps, its writes. */
async function ended() {
  await waitFor(() => {
    const { router } = opened;
    const isThere = router?.state.initialized !== false;
    const isGoing = router !== null && router.state.navigation.state !== 'idle';
    expect({ isThere, isGoing, queries: queries?.isFetching() ?? 0, left: windows.left() }).toEqual(
      {
        isThere: true,
        isGoing: false,
        queries: 0,
        left: [],
      }
    );
  });
}

/** Ends what the pages listen to at the window, which all windows of this spec share. */
const listened: (() => void)[] = [];
function noteListeners() {
  const targets: EventTarget[] = [window, document];
  for (const target of targets) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation((...parts) => {
      listened.push(() => target.removeEventListener(...parts));
      add(...parts);
    });
  }
}

/** The window goes, once it has ended its work. What it does after that fails the spec. */
async function closeApp() {
  act(() => opened.roots.splice(0).forEach(root => root.unmount()));
  document.getElementById('app')?.remove();
  await waitFor(() => expect(windows.left()).toEqual([]));
  windows.end();
  expect(windows.tooLate).toEqual([]);
  // A closed window hears nothing any more, and nothing of it stays in the memory.
  listened.splice(0).forEach(end => end());
}

const quietMs = 1000;
/**
 * Until the pages have ended what they began, and have asked nothing for a while after it. The
 * tests of a stored wallet wait in the same way, and there each page asks within this time.
 */
async function quiet() {
  let before;
  do {
    before = asked.length;
    await ended();
    await wait(quietMs);
  } while (asked.length > before);
}

/**
 * A window of the app at this address, with the wallet and the session the storage has. Without
 * an address it is the same entry of the history loaded once more.
 */
async function openApp(address?: string) {
  if (address !== undefined) window.history.replaceState(null, '', address);
  if (isRaising) replaceFeeDialog();
  await loadPasswordWorker();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText(text: string) {
        copied.push(text);
        return Promise.resolve();
      },
    },
  });
  function refuseFetch(input: unknown, init?: { body?: unknown }) {
    return new Promise(() =>
      refuse(input instanceof Request ? input.url : String(input), init?.body ?? '')
    );
  }
  vi.stubGlobal('fetch', refuseFetch);
  // The router makes a request of each address. Node takes no signal of jsdom.
  const NodeRequest = Request;
  vi.stubGlobal(
    'Request',
    class extends NodeRequest {
      constructor(input: string | URL | Request, init: RequestInit = {}) {
        super(input, { ...init, signal: undefined });
      }
    }
  );
  vi.stubGlobal('WebSocket', function WebSocket(url: string) {
    refuse(url);
  });
  class ResizeObserver {
    observe = () => undefined;
    unobserve = () => undefined;
    disconnect = () => undefined;
  }
  function requestIdleCallback(run: () => void) {
    return setTimeout(run, 0);
  }
  function requestAnimationFrame(run: (time: number) => void) {
    return setTimeout(() => run(performance.now()), 0);
  }
  const cancelAnimationFrame = clearTimeout;
  vi.stubGlobal('requestIdleCallback', requestIdleCallback);
  vi.stubGlobal('requestAnimationFrame', requestAnimationFrame);
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame);
  vi.stubGlobal('ResizeObserver', ResizeObserver);
  // The window of the setup is not the global scope of the test.
  Object.assign(window, {
    requestIdleCallback,
    requestAnimationFrame,
    cancelAnimationFrame,
    ResizeObserver,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  /** Answers by callback or promise, as the browser does. */
  function query(_: object, callback?: (tabs: object[]) => void) {
    const tabs = [{ id: 7 }];
    callback?.(tabs);
    return Promise.resolve(tabs);
  }
  vi.stubGlobal('chrome', {
    ...chrome,
    storage: browser.chromeStorage,
    tabs: { query, create: () => Promise.resolve({ id: 8 }) },
    runtime: {
      id: 'cat21',
      getURL: (path: string) => path,
      getManifest: () => ({ version: '0.0.0' }),
      onMessage: { addListener: () => undefined, removeListener: () => undefined },
      connect() {
        const listeners: ((answer: unknown) => void)[] = [];
        return {
          postMessage(message: unknown) {
            messages.push(JSON.stringify(message));
            answerPort(message, answer => listeners.forEach(listener => listener(answer)));
          },
          disconnect: () => undefined,
          onMessage: {
            addListener: (listener: (answer: unknown) => void) => void listeners.push(listener),
          },
          onDisconnect: { addListener: () => undefined },
        };
      },
      sendMessage(message: unknown) {
        messages.push(JSON.stringify(message));
        return Promise.resolve();
      },
    },
  });
  const container = document.createElement('div');
  container.id = 'app';
  document.body.append(container);
  opened.router = null;
  opened.isOpen = false;
  const { storage } = await import('@shared/storage/storage-driver');
  const work = windows.open({ name: address ?? 'the same page', storage });
  const { persistor, store } = await import('@app/store');
  const { storedPartOf } = await import('@shared/storage/redux-persist');
  work.follow({ store, persistor, storedPartOf: state => storedPartOf({ ...state }) });
  const { analytics } = await import('@shared/utils/analytics');
  opened.drawn = '';
  vi.spyOn(analytics, 'page').mockImplementation((_, path) => {
    opened.drawn = String(path);
    return Promise.resolve();
  });
  const { queryClient } = await import('@app/common/persistence');
  queries = queryClient;
  await import('@app/index');
  await vi.waitFor(() => expect(opened.router).not.toBeNull(), limit);
  await ended();
  const router = routerOfWindow();
  if (!router) throw new Error('The app has no router');
  opened.isOpen = true;
  return { router, store };
}
type OpenApp = Awaited<ReturnType<typeof openApp>>;

function pathsOf(routes: RouteObject[], parent = ''): string[] {
  return routes.flatMap(({ path, children = [] }) => {
    const own = path?.startsWith('/') ? path : [parent, path].filter(Boolean).join('/');
    return [...(path === undefined ? [] : [own]), ...pathsOf(children, own)];
  });
}
/** Each address of the route table once, a parameter filled with its name. */
function addressesOf({ routes }: OpenRouter) {
  const paths = pathsOf(routes).map(path =>
    `/${path}`
      .replace(/\/\*$/u, path === '*' ? '/no-such-page' : '/')
      .replaceAll(':', '')
      .replace(/^\/+/u, '/')
  );
  return [...new Set(paths)];
}
function stateFor(path: string) {
  return path === RouteUrls.IncreaseBtcFee ? { state: { btcTx } } : undefined;
}
async function visitAll({ router }: OpenApp) {
  for (const path of addressesOf(router)) {
    await act(() => router.navigate(path, stateFor(path)));
    await ended();
    if (!path.startsWith(`/${RouteUrls.Receive}`)) continue;
    // Opened from the home page, which then stays behind it.
    await act(() => router.navigate(path, { state: { backgroundLocation: { pathname: '/' } } }));
    await ended();
  }
  await quiet();
}
async function makeWords({ store }: OpenApp) {
  const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
  act(() => void store.dispatch(inMemoryKeyActions.generateWalletKey(words)));
}
/** As the wallet is in the window and in the storage once a password is set. */
async function storeWords({ store }: OpenApp) {
  const { encryptMnemonic } = await import('@shared/crypto/mnemonic-encryption');
  const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
  const { userAddsWallet } = await import('@leather.io/state/wallet');
  const { keySlice } = await import('@app/store/software-keys/software-key.slice');
  answerAtOnce();
  const { encryptedSecretKey, salt } = await encryptMnemonic({ secretKey: words, password });
  const fingerprint = getMnemonicRootKeyFingerprint(words);
  act(() => {
    store.dispatch(
      userAddsWallet({
        wallet: { createdOn: '2026-01-01T00:00:00.000Z', fingerprint, type: 'software' },
        accountKeychains: [],
      })
    );
    store.dispatch(
      keySlice.actions.createSoftwareWalletComplete({
        salt,
        key: { type: 'software', id: fingerprint, encryptedSecretKey },
      })
    );
  });
  await vi.waitFor(
    () => expect(JSON.stringify(browser.local.all()['persist:root'])).toContain(encryptedSecretKey),
    limit
  );
}

async function paste(phrase: string) {
  const input = await screen.findByTestId('mnemonic-input-1');
  input.focus();
  fireEvent.paste(input, { clipboardData: { getData: () => phrase } });
  await waitFor(() => {
    const isAsking = screen.queryByText('Remove and restore') !== null;
    expect(isAsking || pathOfWindow() === RouteUrls.SetPassword).toBe(true);
  });
  await ended();
}
async function restoreOther({ router }: OpenApp) {
  await act(() => router.navigate(RouteUrls.ForgotPassword));
  await paste(otherWords);
  for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
  fireEvent.click(screen.getByRole('button', { name: 'Remove and restore' }));
  await waitFor(() => expect(router.state.location.pathname).toBe(RouteUrls.SetPassword));
}

async function expectHomePage() {
  await screen.findAllByTestId(HomePageSelectors.HomePageContainer);
  await screen.findAllByTestId(SettingsSelectors.CurrentAccountDisplayName);
  expect(screen.getAllByTestId(HomePageSelectors.HomePageContainer)).toHaveLength(1);
  expect(screen.getAllByTestId(SettingsSelectors.CurrentAccountDisplayName)).not.toHaveLength(0);
  expect(crashedPages()).toEqual([]);
}

/** What a window left in the browser that stored the wallet and was closed. */
let stored: ReturnType<typeof browser.local.all> | null = null;
/** A window opened over a stored wallet whose key the browser session does not have. */
async function lockedApp(address: string, session: Record<string, unknown> = {}) {
  if (stored === null) {
    const maker = await openApp('/index.html#/');
    await makeWords(maker);
    await storeWords(maker);
    await closeApp();
    expect(browser.session.all()).toEqual({});
    stored = browser.local.all();
  } else {
    // Each test has a copy of its own.
    await browser.local.put(stored);
  }
  await browser.session.put(session);
  opened.entries = window.history.length;
  const app = await openApp(address);
  await waitFor(() => {
    expect(app.router.state.location.pathname).toBe(RouteUrls.Unlock);
    expect(screen.queryByTestId(SettingsSelectors.EnterPasswordInput)).not.toBeNull();
  });
  await ended();
  return app;
}

describe('what counts as an address', () => {
  it('is not a salt or an encrypted Secret Key, whatever hex digits it has', async () => {
    const salt = 'bc1f09bc1abc0d4e';
    const encryptedSecretKey = `7abc1${'bc1ade'.repeat(8)}0bc1`;
    await browser.local.put({ 'persist:root': { salt, encryptedSecretKey } });
    expect(JSON.stringify(browser.local.all())).toContain(encryptedSecretKey);
    expect(addressesStored()).toEqual([]);
  });

  // Of BIP84, BIP86 and BIP32, and as a QR code has the first one.
  it.each([
    'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
    'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
    'BC1QCR8TE4KR609GCAWUTMRZA0J4XV80JY8Z306FYU',
    'xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8',
    'SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7',
  ])('is %s, in the storage and in the page', async address => {
    await browser.local.put({ 'persist:root': { address } });
    expect(addressesStored()).toEqual([address]);
    const page = document.createElement('p');
    page.textContent = address;
    document.body.append(page);
    expect(addressesDrawn()).toEqual([address]);
    page.remove();
  });
});

describe('a Secret Key this window has not stored', { timeout: 180_000 }, () => {
  // First, since the other test proves nothing where the pages show and ask nothing at all.
  it.each([
    { path: '/receive/btc', isDrawn: true },
    { path: '/send/btc', isDrawn: false },
    { path: RouteUrls.IncreaseBtcFee, isDrawn: false },
  ])('has its address at $path once this window has stored it', async ({ path, isDrawn }) => {
    const app = await openApp('/index.html#/');
    await makeWords(app);
    await storeWords(app);
    const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
      '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
    );
    const { address } = getNativeSegwitMainnetAddressFromMnemonic(words)(0);
    // The service worker is told which addresses to watch.
    const watched = messages.filter(message =>
      message.includes(InternalMethods.AddressMonitorUpdated)
    );
    expect(watched.at(-1)).toContain(address);
    // The window went to the home page by itself, which asks for the balance.
    expect(app.router.state.location.pathname).toBe(RouteUrls.Home);
    await expectHomePage();
    await quiet();
    expect(asked.join('\n')).toContain(address);
    // A page that shows and asks nothing of its own, until the pages before it are done.
    await act(() => app.router.navigate(RouteUrls.UnauthorizedRequest));
    await quiet();
    noteWhatIsLeft();
    drawn = [];
    asked = [];
    await quiet();
    expect([addressesDrawn(), asked]).toEqual([[], []]);

    await act(() => app.router.navigate(path, stateFor(path)));
    await quiet();
    expect(app.router.state.location.pathname).toBe(path);
    expect(crashedPages()).toEqual([]);
    if (!isDrawn) {
      expect(asked.join('\n')).toMatch(addressLike);
      return;
    }
    expect(screen.getByTestId(SharedComponentsSelectors.AddressDisplayer).textContent).toBe(
      address
    );
    expect(addressesDrawn().join('\n')).toContain(address);
  });

  async function makeNew() {
    fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignUpBtn));
    await screen.findByTestId(OnboardingSelectors.BackUpSecretKeyBtn);
  }
  const ways = {
    'made new': {
      start: () => openApp('/index.html#/'),
      async enter({ router }: OpenApp) {
        await act(() => router.navigate(RouteUrls.Onboarding));
        await makeNew();
      },
      leadsTo: RouteUrls.BackUpSecretKey,
      staysAt: RouteUrls.BackUpSecretKey,
    },
    'entered as an existing one': {
      start: () => openApp('/index.html#/'),
      async enter({ router }: OpenApp) {
        await act(() => router.navigate(RouteUrls.Onboarding));
        fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignInLink));
        await paste(words);
      },
      leadsTo: RouteUrls.SetPassword,
      staysAt: RouteUrls.SetPassword,
    },
    'entered in place of a forgotten password': {
      start: () => lockedApp('/index.html#/'),
      enter: restoreOther,
      leadsTo: RouteUrls.SetPassword,
      // It is dropped as its page is left, and the stored wallet is locked.
      staysAt: RouteUrls.Unlock,
    },
  };

  it.each(Object.entries(ways))(
    'has no address on any page, and nothing leaves with one, when it was %s',
    async (_, { start, enter, leadsTo, staysAt }) => {
      const app = await start();
      const paths = addressesOf(app.router);
      expect(paths).toEqual(
        expect.arrayContaining(['/receive/btc', '/send/btc', '/send/btc/confirm', '/get-addresses'])
      );
      // What the pages ask for without this Secret Key.
      await visitAll(app);
      const askedWithout = new Set(asked);
      noteWhatIsLeft();
      asked = [];
      messages = [];
      drawn = [];

      await enter(app);
      expect(app.router.state.location.pathname).toBe(leadsTo);
      await visitAll(app);

      // In one, so that a page that crashed hides none of the others.
      expect({
        crashed: crashedPages(),
        drawn: addressesDrawn(),
        asked: asked.filter(request => !askedWithout.has(request)),
        sent: messages.filter(message => message.match(addressLike)),
        stored: addressesStored(),
        copied,
      }).toEqual({ crashed: [], drawn: [], asked: [], sent: [], stored: [], copied: [] });
      // Where it is still there, the pages could have shown its addresses.
      await act(() => app.router.navigate(leadsTo));
      expect(app.router.state.location.pathname).toBe(staysAt);
    }
  );

  it('asks for nothing either when the Back button leads to the home page', async () => {
    const app = await openApp('/index.html#/');
    expect(app.router.state.location.pathname).toBe(RouteUrls.Onboarding);
    await makeNew();
    await quiet();
    asked = [];
    opened.visited.length = 0;
    // To the start page, and then to the home page, which leads back to the start page.
    for (const steps of [1, 3]) {
      act(() => window.history.back());
      await waitFor(() => expect(opened.visited.length).toBeGreaterThanOrEqual(steps));
      await ended();
    }
    await quiet();
    expect(opened.visited).toEqual([RouteUrls.Onboarding, RouteUrls.Home, RouteUrls.Onboarding]);
    expect(asked.filter(request => request.match(addressLike))).toEqual([]);
    expect(addressesDrawn()).toEqual([]);
  });
});

describe('a locked wallet this window read at its start', { timeout: 60_000 }, () => {
  async function unlock() {
    answerAtOnce();
    fireEvent.change(await screen.findByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: password },
    });
    // The page after it is a later one than this.
    await waitFor(() => expect(opened.drawn).toBe(RouteUrls.Unlock));
    fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
    await waitFor(() => {
      expect(pathOfWindow()).not.toBe(RouteUrls.Unlock);
      // Drawn too, as the page itself or as the error page in its place.
      expect(opened.drawn).toBe(pathOfWindow());
    });
    await ended();
  }

  it.each(['/index.html#/', '/index.html#/no-such-page', '/popup.html#/'])(
    'asks for the password once at %s, and opens the home page after it',
    async address => {
      const { router } = await lockedApp(address);
      expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
      await unlock();
      expect(opened.visited).toEqual([RouteUrls.Unlock, RouteUrls.Home]);
      await expectHomePage();
    }
  );

  it.each([
    `/index.html#${RouteUrls.Settings}`,
    '/index.html#/receive/btc',
    '/index.html#/send/btc',
    `/popup.html#${RouteUrls.Settings}`,
    '/popup.html#/receive/btc',
  ])('asks for the password once at %s, and opens that page after it', async address => {
    const { router } = await lockedApp(address);
    await unlock();
    const page = address.split('#')[1];
    expect(opened.visited).toEqual([RouteUrls.Unlock, page]);
    expect(router.state.location.pathname).toBe(page);
    expect(passwordField()).toBeNull();
    expect(crashedPages()).toEqual([]);
    // The password page has taken the place of the page, and the page its place again. The
    // receive page opened on its own adds an entry itself, to have the home page behind it.
    if (!page.startsWith(`/${RouteUrls.Receive}`))
      expect(window.history.length).toBe(opened.entries);
  });

  it('asks in the popup too, and the send form begun there comes back whole', async () => {
    const begun = { symbol: 'btc', recipient: 'the recipient typed before', amount: '0.0123' };
    const { router } = await lockedApp('/popup.html#/', { 'form-state-7': begun });
    expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
    expect(browser.session.all()['form-state-7']).toEqual(begun);
    await unlock();
    expect(router.state.location.pathname).toBe('/send/btc');
    expect(router.state.location.state).toEqual({ ...begun, isSendingMax: false });
  });

  function passwordField() {
    return screen.queryByTestId(SettingsSelectors.EnterPasswordInput);
  }
  async function expectAsked({ router }: OpenApp) {
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
      expect(passwordField()).not.toBeNull();
    });
    await ended();
  }
  /** As the lock of the settings and of another window leaves the store of this one. */
  async function loseKey(app: OpenApp) {
    const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
    act(() => void app.store.dispatch(inMemoryKeyActions.lockWallet()));
  }

  /** A finished transaction of somebody's coin. */
  async function signedTransaction(index = 0) {
    const { segwitKey, segwitPayment } = await import('@tests/unit/psbt-signing-wallet');
    const { Transaction } = await import('@scure/btc-signer');
    const { script } = segwitPayment();
    const tx = new Transaction();
    const witnessUtxo = { script, amount: 11_000n };
    tx.addInput({ txid: 'ab'.repeat(32), index, witnessUtxo });
    tx.addOutput({ script, amount: 10_000n });
    tx.sign(segwitKey.privateKey);
    tx.finalize();
    return { rawTx: tx.hex, txid: tx.id };
  }

  const secret = 'only for the page itself';
  const typed = { recipient: 'the recipient typed before', amount: '0.0123' };
  /** Whatever a page may have, in one state. */
  const state = {
    ...typed,
    values: { ...typed, tx: secret },
    tx: secret,
    unsignedTx: secret,
    utxos: [secret],
    intent: { recipient: secret },
    message: secret,
    error: { message: secret },
    inputsToSign: [secret],
    btcTx: { ...btcTx, note: secret },
    backgroundLocation: { pathname: '/', state: { tx: secret } },
  };

  function isErrorPage() {
    return document.body.textContent?.includes(crashText) === true;
  }
  interface Outcome {
    /** The page that is open in the end. */
    opens: string;
    shows:
      | 'the page'
      | 'the page, without a password'
      | 'the error page'
      | 'the error page, and closes';
  }
  function each(shows: Outcome['shows'], ...addresses: string[]): Record<string, Outcome> {
    return Object.fromEntries(addresses.map(opens => [opens, { opens, shows }]));
  }
  function leadTo(opens: string, ...addresses: string[]): Record<string, Outcome> {
    return Object.fromEntries(addresses.map(address => [address, { opens, shows: 'the page' }]));
  }
  const home: Outcome = { opens: RouteUrls.Home, shows: 'the page' };

  /**
   * Each address of the route table, a parameter filled with its name, except the steps with a
   * Ledger: what a window without the request of a site shows there after the password.
   */
  const outcomes: Record<string, Outcome> = {
    ...each(
      'the page',
      '/',
      '/receive',
      '/receive/stx',
      '/receive/btc',
      '/receive/btc-taproot',
      '/receive/collectible',
      '/send',
      '/send/btc',
      '/send/btc/disabled',
      '/send/btc/choose-fee',
      '/send/stx',
      '/send/stx/edit-tx-nonce',
      '/token/',
      '/view-secret-key',
      '/settings',
      '/cat21-agent-policy',
      '/cat21-mint',
      '/cat21-transfer',
      '/cat21-create-ask',
      '/cat21-buy',
      '/cat21-list',
      '/manage-tokens',
      '/select-theme',
      '/transaction',
      '/transaction/edit-tx-nonce'
    ),
    // They belong to no wallet.
    ...each('the page, without a password', '/unauthorized-request', '/forgot-password'),
    // A review and a sheet open the form they belong to.
    ...leadTo('/send/btc', '/send/btc/confirm', '/send/btc/recipient-accounts'),
    ...leadTo('/send/stx', '/send/stx/recipient-accounts'),
    // Nobody has a token of this name, so its form opens the choice of what to send.
    ...leadTo('/send', '/send/symbol/contractId'),
    ...leadTo('/cat21-mint', '/cat21-mint-confirm'),
    ...leadTo('/cat21-transfer', '/cat21-transfer-confirm'),
    ...leadTo('/cat21-create-ask', '/cat21-create-ask-confirm'),
    ...leadTo('/cat21-buy', '/cat21-buy-confirm'),
    // They show what another page hands them, or belong to no open wallet.
    ...leadTo(
      '/',
      '/increase-fee/btc',
      '/send/btc/error',
      '/sent/btc/txId',
      '/send/stx/confirm',
      '/send/stx/confirm/broadcast-error',
      '/send/symbol/contractId/confirm',
      '/send/symbol/contractId/confirm/broadcast-error',
      '/send/symbol/contractId/edit-tx-nonce',
      '/send/symbol/contractId/recipient-accounts',
      '/sent/symbol/txid',
      '/unlock',
      '/request-error',
      '/get-started',
      '/back-up-secret-key',
      '/set-password',
      '/sign-in',
      '/cat21-accept-bid-confirm',
      '/transaction/broadcast-error',
      '/stx-call-contract/edit-nonce',
      '/stx-call-contract/broadcast-error',
      '/stx-deploy-contract/edit-nonce',
      '/stx-deploy-contract/broadcast-error',
      '/stx-sign-transaction/edit-nonce',
      '/stx-sign-transaction/broadcast-error',
      '/stx-transfer-sip9-nft/edit-nonce',
      '/stx-transfer-sip9-nft/broadcast-error',
      '/stx-transfer-sip10-ft/edit-nonce',
      '/stx-transfer-sip10-ft/broadcast-error',
      '/stx-transfer-stx/edit-nonce',
      '/stx-transfer-stx/broadcast-error',
      '/sign-psbt/summary',
      '/no-such-page'
    ),
    // The wallet opens these with a request in the address. Without one they have nothing to show.
    ...each(
      'the error page',
      '/choose-account',
      '/signature',
      '/psbt',
      '/get-addresses',
      '/sign-bip322-message',
      '/sign-psbt',
      '/sign-stacks-message',
      '/stx-sign-transaction/edit-tx-nonce'
    ),
    ...each(
      'the error page, and closes',
      '/send-transfer',
      '/send-transfer/edit-fee',
      '/stx-call-contract',
      '/stx-call-contract/edit-fee',
      '/stx-deploy-contract',
      '/stx-deploy-contract/edit-fee',
      '/stx-sign-transaction',
      '/stx-sign-transaction/edit-fee',
      '/stx-transfer-sip9-nft',
      '/stx-transfer-sip9-nft/edit-fee',
      '/stx-transfer-sip10-ft',
      '/stx-transfer-sip10-ft/edit-fee',
      '/stx-transfer-stx',
      '/stx-transfer-stx/edit-fee'
    ),
  };

  const stepsOfMessage = [
    'connect-your-ledger',
    'ledger-connection-error',
    'successfully-connected-your-ledger',
    'checking-app-version',
    'please-wait',
    'awaiting-approval',
    'your-ledger-disconnected',
    'action-rejected',
    'wrong-ledger-device',
    'ledger-payload-invalid',
    'unsupported-browser',
  ];
  const stepsOfTransaction = [
    ...stepsOfMessage,
    'outdated-app-warning',
    'transaction-broadcast-error',
  ];
  /** The steps with a Ledger, at each page that signs. */
  const signing = [
    ...['/signature', '/sign-stacks-message'].map(address => ({ address, steps: stepsOfMessage })),
    ...[
      '/send/btc',
      '/send/btc/choose-fee',
      '/send/stx/confirm',
      '/send/symbol/contractId/confirm',
      '/transaction',
      '/send-transfer',
      '/sign-bip322-message',
      '/sign-psbt',
      '/stx-call-contract',
      '/stx-deploy-contract',
      '/stx-sign-transaction',
      '/stx-transfer-sip9-nft',
      '/stx-transfer-sip10-ft',
      '/stx-transfer-stx',
    ].map(address => ({ address, steps: stepsOfTransaction })),
  ];

  /** What the window shows now, as it was drawn. */
  function shownNow() {
    return {
      opens: pathOfWindow(),
      drawn: opened.drawn,
      isErrorPage: isErrorPage(),
      asks: passwordField() !== null,
      closing: [...new Set(closing)],
      crashed: crashedPages(),
    };
  }
  /** Nothing else of a page is in the history: neither a transaction nor a message. */
  function expectNothingKept() {
    expect(JSON.stringify(window.history.state)).not.toContain(secret);
  }

  /**
   * Opens a page while the wallet is locked, and locks the wallet once more while the page is
   * open. The window is locked at its start.
   */
  async function expectOutcome(app: OpenApp, address: string, { opens, shows }: Outcome) {
    const expected = {
      opens,
      drawn: opens,
      isErrorPage: shows.startsWith('the error page'),
      asks: passwordOf(opens),
      closing: shows === 'the error page, and closes' ? [opens] : [],
      crashed: shows.startsWith('the error page') ? [opens] : [],
    };
    async function expectShown() {
      await waitFor(() => expect(isErrorPage()).toBe(expected.isErrorPage));
      await ended();
      expect(shownNow()).toEqual(expected);
    }

    await act(() => app.router.navigate(`${address}?requestId=7`, { state }));
    await ended();
    if (shows === 'the page, without a password') {
      await waitFor(() => expect(opened.drawn).toBe(opens));
      return await expectShown();
    }
    await expectAsked(app);
    // The password page itself keeps what this test opened it with.
    if (address !== RouteUrls.Unlock) expectNothingKept();
    await unlock();
    await expectShown();

    await loseKey(app);
    // The error page asks for no password.
    if (expected.isErrorPage) return await expectShown();
    await expectAsked(app);
    expectNothingKept();
    await unlock();
    await expectShown();
  }

  describe.each(['index', 'popup'])('in %s.html', page => {
    it('has one of the cases below for each address of the route table', async () => {
      const { router } = await lockedApp(`/${page}.html#/`);
      const steps = signing.flatMap(({ address, steps }) =>
        steps.map(step => `${address}/${step}`)
      );
      expect([...Object.keys(outcomes), ...steps].sort()).toEqual(addressesOf(router).sort());
    });

    const cases = Object.entries(outcomes).map(([address, outcome]) => ({ address, ...outcome }));
    it.each(cases)('$address: $shows at $opens', async ({ address, opens, shows }) => {
      const app = await lockedApp(`/${page}.html#/`);
      await expectOutcome(app, address, { opens, shows });
    });

    it.each(signing)('$address: each step with a Ledger leads home', async ({ address, steps }) => {
      const app = await lockedApp(`/${page}.html#/`);
      for (const step of steps) {
        await expectOutcome(app, `${address}/${step}`, home);
        await loseKey(app);
        await expectAsked(app);
      }
    });

    it('opens the same page again after "Lock", which loads the window anew', async () => {
      const app = await lockedApp(`/${page}.html#${RouteUrls.Settings}`);
      await unlock();
      const entries = window.history.length;
      fireEvent.click(screen.getByTestId(SettingsSelectors.LockListItem));
      await expectAsked(app);
      expect(browser.session.all().encryptionKey).toBeUndefined();
      await closeApp();
      const again = await openApp();
      await expectAsked(again);
      await unlock();
      expect(again.router.state.location.pathname).toBe(RouteUrls.Settings);
      expect(passwordField()).toBeNull();
      expect(window.history.length).toBe(entries);
    });

    it('asks no more once the wallet is open, by Back and Forward and with more entries', async () => {
      const app = await lockedApp(`/${page}.html#${RouteUrls.Settings}`);
      const { router } = app;
      // Two entries on purpose, on top of the one of the settings.
      await act(() => router.navigate(RouteUrls.Unlock));
      await act(() => router.navigate(RouteUrls.Unlock));
      await expectAsked(app);
      await unlock();
      expect(router.state.location.pathname).toBe(RouteUrls.Home);
      for (const [step, path] of [
        [-1, RouteUrls.Home],
        [-1, RouteUrls.Settings],
        [1, RouteUrls.Home],
        [1, RouteUrls.Home],
      ] as const) {
        const { key } = router.state.location;
        act(() => window.history.go(step));
        await waitFor(() => {
          expect(router.state.location.key).not.toBe(key);
          expect(router.state.location.pathname).toBe(path);
        });
        await ended();
        expect(passwordField()).toBeNull();
      }
    });

    it('leads on also when Back is pressed again before the page is drawn', async () => {
      const app = await lockedApp(`/${page}.html#${RouteUrls.Settings}`);
      const { router } = app;
      await act(() => router.navigate(RouteUrls.Unlock));
      await act(() => router.navigate(RouteUrls.Unlock));
      await expectAsked(app);
      await unlock();
      const { key } = router.state.location;
      const again = Promise.withResolvers<void>();
      let isPressed = false;
      router.subscribe(({ location }) => {
        if (isPressed || location.key === key || location.pathname !== RouteUrls.Home) return;
        isPressed = true;
        // React draws nothing of a step before it ends, as on a slow computer.
        again.resolve(
          act(async () => {
            window.history.back();
            await vi.waitFor(() => expect(router.state.location.pathname).not.toBe(RouteUrls.Home));
          })
        );
      });
      const replaced = vi.spyOn(window.history, 'replaceState');
      act(() => window.history.back());
      await again.promise;
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(RouteUrls.Settings);
        expect(opened.drawn).toBe(RouteUrls.Settings);
      });
      await quiet();
      expect(passwordField()).toBeNull();
      // Each of the two led on once, and nothing else came of it.
      expect(replaced.mock.calls.map(([, , url]) => url)).toEqual([
        `#${RouteUrls.Home}`,
        `#${RouteUrls.Settings}`,
      ]);
      expect(reloaded.from).toEqual([]);
      expect(screen.queryByTestId('kept-toast')).toBeNull();
    });
  });
  /** The page with the words asks for the password also while the wallet is open. */
  function passwordOf(pathname: string) {
    return pathname === RouteUrls.ViewSecretKey;
  }

  it('goes on to the home page when the person took the logo of the password page', async () => {
    const app = await lockedApp(`/popup.html#${RouteUrls.Settings}`);
    await act(() => app.router.navigate(RouteUrls.Home));
    await expectAsked(app);
    await unlock();
    expect(app.router.state.location.pathname).toBe(RouteUrls.Home);
    await expectHomePage();
  });

  it('stays with its message after a wrong password', async () => {
    const app = await lockedApp(`/popup.html#${RouteUrls.Settings}`);
    answerAtOnce();
    fireEvent.change(screen.getByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: 'another password' },
    });
    fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
    await screen.findByText('The password you entered is invalid');
    await ended();
    expect(app.router.state.location.pathname).toBe(RouteUrls.Unlock);
    await unlock();
    expect(app.router.state.location.pathname).toBe(RouteUrls.Settings);
  });

  describe('a transaction that may have been sent', () => {
    const notice = 'The transaction may have been sent';
    const signPsbt = '#/sign-psbt?requestId=7&hex=00&tabId=7&origin=https%3A%2F%2Fcat21.space';
    const sendTransfer = '#/send-transfer?requestId=7&tabId=7&origin=https%3A%2F%2Fcat21.space';
    const pages = [
      { way: 'a send in the popup', window: '/popup.html#/', page: RouteUrls.SendBtcError },
      { way: 'a send in a tab', window: '/index.html#/', page: RouteUrls.SendBtcError },
      { way: 'sendTransfer', window: `/popup.html${sendTransfer}`, page: RouteUrls.SendBtcError },
      { way: 'signPsbt', window: `/popup.html${signPsbt}`, page: RouteUrls.RequestError },
    ];
    // These pages have no "Lock" of their own; its steps are the last of these.
    const locks: Record<string, (app: OpenApp) => Promise<OpenApp>> = {
      async 'the lock of another window'(app) {
        await loseKey(app);
        return app;
      },
      async 'a session without the key'() {
        await closeApp();
        await browser.session.api.remove('encryptionKey');
        return openApp();
      },
      async 'a lock and a window loaded again'(app) {
        await browser.session.api.remove('encryptionKey');
        await loseKey(app);
        await expectAsked(app);
        await closeApp();
        return openApp();
      },
    };

    describe.each(pages)('says so after $way', ({ window: address, page }) => {
      it.each(Object.entries(locks))('and again after %s', async (_, lock) => {
        const app = await lockedApp(address);
        await unlock();
        const error = { message: secret };
        const { shownWallet } = await import('./page-after-unlock');
        const of = shownWallet(app.store.getState());
        const known = { title: notice, message: secret, error, isOutcomeUnknown: true, of };
        await act(() => app.router.navigate(page, { replace: true, state: known }));
        await screen.findByText(notice);
        messages = [];
        drawn = [];

        const again = await lock(app);
        await expectAsked(again);
        expect(JSON.stringify(window.history.state)).not.toContain(secret);
        opened.visited.length = 0;
        await unlock();

        expect(await screen.findByText(notice)).toBeTruthy();
        // The request is not opened again, so nobody signs it a second time.
        expect(opened.visited).toEqual([page]);
        expect(window.history.length).toBe(opened.entries);
        expect(again.router.state.location.state).toEqual({
          isOutcomeUnknown: true,
          of,
        });
        expect(document.body.textContent).not.toContain('another account or network');
        expect(reloaded.from).toEqual([]);
        noteWhatIsLeft();
        expect(drawn.filter(text => /error broadcasting|unable to broadcast/iu.test(text))).toEqual(
          []
        );
        expect(messages.filter(message => message.includes('jsonrpc'))).toEqual([]);
      });
    });
  });

  describe.each(['index', 'popup'])('a send from %s.html', page => {
    const recipient = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
    const elsewhere = 'The wallet may be on another account or network now.';
    const answers = {
      sent(txid: string) {
        return { result: 'sent', txid };
      },
      'not sent': () => ({ result: 'refused', reason: 'locked' }),
      unknown: () => ({ result: 'unknown', detail: secret }),
    };
    const told = {
      sent: 'The transaction was sent.',
      'not sent': 'The transaction was not sent.',
      unknown: 'The transaction may have been sent',
    };

    /** A payment as the pages of a send hand it on, and which of the coins it spends. */
    const payment = { amount: '0.0001', to: recipient, isSendingMax: false, coin: 0 };
    function reviewOf({ amount, to, isSendingMax }: typeof payment, rawTx: string) {
      return {
        tx: rawTx,
        unsignedTx: rawTx,
        values: { recipient: to, amount, symbol: 'btc' },
        isSendingMax,
        fee: 1_000,
        droppedChange: 0,
        feeRate: 5,
        choice: { option: 'standard' },
        calculatedAt: Date.now(),
        change: null,
        time: '',
      };
    }
    /** The review page asks the service worker as it opens. A send is answered once it is told to. */
    function nextOrder() {
      const order = Promise.withResolvers<(answer: unknown) => void>();
      answerPort = (message, reply) => {
        const { kind } = Object(message);
        if (kind === 'touched') reply({ kind, held: [], freed: [] });
        if (kind === 'send') order.resolve(answer => reply({ kind, answer }));
      };
      return order.promise;
    }
    /** Presses the button of the open review page. */
    async function pressConfirm() {
      const confirm = await screen.findByRole<HTMLButtonElement>('button', {
        name: 'Confirm and send transaction',
      });
      await waitFor(() => expect(confirm.disabled).toBe(false));
      fireEvent.click(confirm, { detail: 1 });
      // The coins are not known in this window, so it asks before it sends.
      fireEvent.click(await screen.findByRole('button', { name: 'I understand, continue' }));
    }
    async function confirmSend(app: OpenApp, sent = payment) {
      const order = nextOrder();
      const { rawTx, txid } = await signedTransaction(sent.coin);
      const review = reviewOf(sent, rawTx);
      await act(() => app.router.navigate(RouteUrls.SendBtcConfirmation, { state: review }));
      await pressConfirm();
      return { answer: await order, txid };
    }
    async function sendOnItsWay(sent = payment) {
      const app = await lockedApp(`/${page}.html#/`);
      await unlock();
      return { app, ...(await confirmSend(app, sent)) };
    }
    /** The answers of the service worker, all of them in one go. */
    async function hear(...given: (() => void)[]) {
      await act(async () => {
        given.forEach(give => give());
        await Promise.resolve();
      });
      await ended();
    }
    /** What stays in the browser of the messages and of the page: no payment and no sentence. */
    function expectNothingPrivateStored() {
      const stored = JSON.stringify([window.history.state, { ...window.sessionStorage }]);
      for (const part of [recipient, 'amount', secret, 'transaction', 'activity'])
        expect(stored).not.toContain(part);
    }
    function message() {
      return screen.queryByTestId('kept-toast')?.textContent ?? '';
    }

    it.each(['sent', 'not sent', 'unknown'] as const)(
      'says after the password what came while the password page stood there: %s',
      async result => {
        const { app, answer, txid } = await sendOnItsWay();
        await loseKey(app);
        await expectAsked(app);
        await act(async () => {
          answer(answers[result](txid));
          await Promise.resolve();
        });
        await waitFor(() => expect(JSON.stringify(window.history.state)).toMatch(/"of":/u));
        await waitFor(() =>
          expect(JSON.stringify(window.history.state)).toMatch(/isOutcomeUnknown|"late"/u)
        );
        await expectAsked(app);
        const kept = JSON.stringify(window.history.state);
        expect([kept.includes(recipient), kept.includes(secret), kept.includes('amount')]).toEqual([
          false,
          false,
          false,
        ]);
        await unlock();

        expect(await screen.findByText(told[result])).toBeTruthy();
        expect(document.body.textContent?.includes(txid)).toBe(result !== 'not sent');
        expect(document.body.textContent).not.toContain(elsewhere);
        expect(app.router.state.location.pathname).toBe(
          result === 'sent' ? `/sent/btc/${txid}` : RouteUrls.SendBtcError
        );
        expect(crashedPages()).toEqual([]);
      }
    );

    it.each(['sent', 'not sent', 'unknown'] as const)(
      'says above the page what came after the password, and again after a lock: %s',
      async result => {
        const { app, answer, txid } = await sendOnItsWay();
        await loseKey(app);
        await expectAsked(app);
        await unlock();
        expect(app.router.state.location.pathname).toBe('/send/btc');
        await hear(() => answer(answers[result](txid)));

        await screen.findByTestId('kept-toast');
        await ended();
        expect(message()).toContain(told[result]);
        expect(message().includes(txid)).toBe(result !== 'not sent');
        // One that was not sent is to be sent again; the form of any other gives way.
        const { pathname, state: open } = app.router.state.location;
        const { recipient: to, amount } = Object(open);
        expect([pathname, to, amount]).toEqual(
          result === 'not sent'
            ? ['/send/btc', recipient, '0.0001']
            : [RouteUrls.Home, undefined, undefined]
        );

        await loseKey(app);
        await expectAsked(app);
        expect(document.body.textContent).not.toContain(told[result]);
        await unlock();
        await screen.findByTestId('kept-toast');
        expect(message()).toContain(told[result]);
      }
    );

    it.each([
      { first: 'sent', second: 'unknown', isTogether: false },
      { first: 'unknown', second: 'sent', isTogether: false },
      { first: 'unknown', second: 'unknown', isTogether: false },
      { first: 'not sent', second: 'unknown', isTogether: true },
      { first: 'unknown', second: 'sent', isTogether: true },
    ] as const)(
      'says each of two results that came at the password page: $first, then $second',
      async ({ first, second, isTogether }) => {
        const { app, ...one } = await sendOnItsWay();
        await loseKey(app);
        await expectAsked(app);
        await unlock();
        const other = await confirmSend(app, { ...payment, amount: '0.0002', coin: 1 });
        await loseKey(app);
        await expectAsked(app);

        // The send that was confirmed last is answered first.
        const given = [
          () => other.answer(answers[first](other.txid)),
          () => one.answer(answers[second](one.txid)),
        ];
        if (isTogether) await hear(...given);
        else {
          await hear(given[0]);
          await waitFor(() =>
            expect(JSON.stringify(window.history.state)).toMatch(/isOutcomeUnknown|"late"/u)
          );
          await hear(given[1]);
        }
        await waitFor(() => expect(window.sessionStorage).toHaveLength(1));
        await expectAsked(app);
        for (const text of Object.values(told))
          expect(document.body.textContent).not.toContain(text);
        expectNothingPrivateStored();
        await unlock();

        // The first has its own page, the second its line above it.
        expect(app.router.state.location.pathname).toBe(
          first === 'sent' ? `/sent/btc/${other.txid}` : RouteUrls.SendBtcError
        );
        await screen.findByTestId('kept-toast');
        expect(message()).toContain(told[second]);
        expect(message()).toContain(one.txid);
        expect(message()).not.toContain(other.txid);
        const whole = document.body.textContent ?? '';
        expect(whole).toContain(told[first]);
        expect(whole.includes(other.txid)).toBe(first !== 'not sent');
        expect(whole).not.toContain(elsewhere);
      }
    );

    it('still says it when the window is loaded again, but not before the password', async () => {
      const { app, answer, txid } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => answer(answers.unknown()));
      expect(message()).toContain(txid);
      expectNothingPrivateStored();

      await browser.session.api.remove('encryptionKey');
      await loseKey(app);
      await expectAsked(app);
      await closeApp();
      noteWhatIsLeft();
      drawn = [];
      const again = await openApp();
      await expectAsked(again);
      noteWhatIsLeft();
      expect(drawn.length).toBeGreaterThan(0);
      expect(drawn.filter(text => text.includes(txid) || text.includes(told.unknown))).toEqual([]);
      await unlock();
      await screen.findByTestId('kept-toast');
      expect(message()).toContain(told.unknown);
      expect(message()).toContain(txid);
      expect(message()).not.toContain(elsewhere);

      const { userSwitchesAccount } = await import('@app/store/active/active.slice');
      const { selectCurrentAccount } = await import(
        '@app/store/software-keys/software-key.selectors'
      );
      const { fingerprint } = selectCurrentAccount(again.store.getState());
      act(() => void again.store.dispatch(userSwitchesAccount({ fingerprint, accountIndex: 1 })));
      expect(message()).toContain(elsewhere);
    });

    it('still says that one may have been sent once another payment was, until it is closed', async () => {
      const { app, ...one } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => one.answer(answers.unknown()));
      const other = await confirmSend(app, { ...payment, amount: '0.0002', coin: 1 });
      await hear(() => other.answer(answers.sent(other.txid)));
      await waitFor(() =>
        expect(app.router.state.location.pathname).toBe(`/sent/btc/${other.txid}`)
      );
      function expectTheFirst() {
        expect(message()).toContain(told.unknown);
        expect(message()).toContain(one.txid);
        expect(message()).not.toContain(other.txid);
      }
      expectTheFirst();
      await closeApp();
      await openApp();
      await screen.findByTestId('kept-toast');
      expectTheFirst();
      const line = await screen.findByTestId('kept-toast');
      fireEvent.click(within(line).getByRole('button', { name: 'Close' }));
      expect(message()).toBe('');
      await closeApp();
      await openApp();
      expect(message()).toBe('');
    });

    it('says nothing more of it once the wallet is removed', async () => {
      const { app, answer } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => answer(answers.unknown()));
      expect(window.sessionStorage).toHaveLength(1);
      const { resetWallet } = await import('@leather.io/state');
      // The service worker removes the wallet before the window shows none.
      await browser.local.api.remove('persist:root');
      act(() => void app.store.dispatch(resetWallet()));
      await waitFor(() => expect(window.sessionStorage).toHaveLength(0));
      await ended();
      expect(message()).toBe('');
    });

    it.each([
      ['cannot be read', () => Promise.reject(new Error('no answer'))],
      [
        'is not read in time',
        // Longer than redux-persist waits before it goes on without the state.
        () => new Promise<never>((_, reject) => setTimeout(reject, 6_000, new Error('late'))),
      ],
    ])('still says it after a window whose stored state %s', async (_, read) => {
      const { app, answer, txid } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => answer(answers.unknown()));
      expect(message()).toContain(txid);
      await closeApp();

      vi.spyOn(browser.local.api, 'get').mockImplementationOnce(read);
      const { store } = await openApp();
      expect(Object.keys(Object(store.getState()).softwareKeys.entities)).toEqual([]);
      expect(message()).toBe('');
      await quiet();
      await closeApp();

      await openApp();
      await screen.findByTestId('kept-toast');
      expect(message()).toContain(told.unknown);
      expect(message()).toContain(txid);
    });

    it('says that it is about another wallet once a restored one took its place', async () => {
      const { app, answer, txid } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => answer(answers.unknown()));
      expect(message()).toContain(txid);
      expect(message()).not.toContain(elsewhere);
      const { selectCurrentAccount } = await import(
        '@app/store/software-keys/software-key.selectors'
      );
      const before = selectCurrentAccount(app.store.getState()).fingerprint;
      await loseKey(app);
      await expectAsked(app);

      await restoreOther(app);
      answerAtOnce();
      fireEvent.change(await screen.findByTestId(OnboardingSelectors.NewPasswordInput), {
        target: { value: `${password} again` },
      });
      await screen.findByText('Strong');
      const set = screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
      await waitFor(() => expect(set.disabled).toBe(false));
      fireEvent.click(set);
      await screen.findByTestId('kept-toast');
      expect(selectCurrentAccount(app.store.getState()).fingerprint).not.toBe(before);
      expect(message()).toContain(told.unknown);
      expect(message()).toContain(txid);
      expect(message()).toContain(elsewhere);
    });

    describe('a page that holds the payment', () => {
      const stays = 'stays';
      const other = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
      const max = { ...payment, isSendingMax: true };
      const pagesOfSend = {
        form: ({ to, amount, isSendingMax }: typeof payment) => ({
          path: '/send/btc',
          state: { recipient: to, amount, isSendingMax },
        }),
        fees: ({ to, amount, isSendingMax }: typeof payment) => ({
          path: RouteUrls.SendBtcChooseFee,
          state: { values: { recipient: to, amount, symbol: 'btc' }, isSendingMax },
        }),
        review: (open: typeof payment) => ({
          path: RouteUrls.SendBtcConfirmation,
          state: reviewOf(open, '00'),
        }),
      };
      it.each([
        ['the form', 'form', payment, payment, 'unknown', RouteUrls.Home],
        ['the page of the fees', 'fees', payment, payment, 'unknown', RouteUrls.Home],
        ['the review', 'review', payment, payment, 'sent', RouteUrls.Home],
        [
          'the amount written another way',
          'form',
          payment,
          { ...payment, amount: '.00010' },
          'sent',
          RouteUrls.Home,
        ],
        [
          'the address in capitals',
          'form',
          payment,
          { ...payment, to: recipient.toUpperCase() },
          'sent',
          RouteUrls.Home,
        ],
        ['all there is, twice', 'form', max, { ...max, amount: '0.0003' }, 'sent', RouteUrls.Home],
        ['one that was not sent', 'fees', payment, payment, 'not sent', stays],
        ['another amount', 'fees', payment, { ...payment, amount: '0.0002' }, 'sent', stays],
        ['another recipient', 'review', payment, { ...payment, to: other }, 'unknown', stays],
        ['all there is, after an amount', 'form', payment, max, 'sent', stays],
        ['all there is, to another recipient', 'form', max, { ...max, to: other }, 'sent', stays],
      ] as const)('gives way or stays with %s', async (_, name, sent, open, result, then) => {
        const { app, answer, txid } = await sendOnItsWay(sent);
        await loseKey(app);
        await expectAsked(app);
        await unlock();
        const { rawTx } = await signedTransaction(1);
        const { path, state: given } = pagesOfSend[name](open);
        const state = name === 'review' ? reviewOf(open, rawTx) : given;
        await act(() => app.router.navigate(path, { replace: true, state }));
        await ended();
        await hear(() => answer(answers[result](txid)));

        await screen.findByTestId('kept-toast');
        await ended();
        expect(message()).toContain(told[result]);
        expect(app.router.state.location.pathname).toBe(then === stays ? path : then);
        expect(crashedPages()).toEqual([]);
        if (then === stays) return;
        // The payment is not one step back either.
        act(() => window.history.back());
        await ended();
        expect(app.router.state.location.state).toBeNull();
        expect(app.router.state.location.pathname).toBe(RouteUrls.Home);
      });

      /** Back and Forward open the same entry of the history, as a page of its own. */
      async function openAgain({ router }: OpenApp) {
        const { key } = router.state.location;
        const review = await screen.findByTestId(SendCryptoAssetSelectors.ConfirmationDetails);
        act(() => window.history.back());
        // React may leave out a page that is gone before it is drawn, and the review would stay.
        await waitFor(() => expect(review.isConnected).toBe(false));
        await ended();
        act(() => window.history.forward());
        await waitFor(() =>
          expect(router.state.location.pathname).toBe(RouteUrls.SendBtcConfirmation)
        );
        await screen.findByTestId(SendCryptoAssetSelectors.ConfirmationDetails);
        await ended();
        expect(router.state.location.key).toBe(key);
      }

      it.each(['sent', 'unknown'] as const)(
        'gives way with the review that was opened again: %s',
        async result => {
          const { app, answer, txid } = await sendOnItsWay();
          await openAgain(app);
          await hear(() => answer(answers[result](txid)));
          await screen.findByTestId('kept-toast');
          await ended();
          expect(message()).toContain(told[result]);
          expect(app.router.state.location.pathname).toBe(RouteUrls.Home);
        }
      );

      it('stays with the review that was opened again and pressed there', async () => {
        const { app, answer, txid } = await sendOnItsWay();
        await openAgain(app);
        const order = nextOrder();
        await pressConfirm();
        const answerAgain = await order;
        await hear(() => answer(answers.unknown()));
        await screen.findByTestId('kept-toast');
        expect(message()).toContain(txid);
        expect(app.router.state.location.pathname).toBe(RouteUrls.SendBtcConfirmation);
        await hear(() => answerAgain(answers.sent(txid)));
        await waitFor(() => expect(app.router.state.location.pathname).toBe(`/sent/btc/${txid}`));
        // Its own page says it, so the line of the same transaction ends.
        expect(message()).toBe('');
      });

      it('stays while it sends the payment itself, and tells its own result', async () => {
        const { app, ...one } = await sendOnItsWay();
        await loseKey(app);
        await expectAsked(app);
        await unlock();
        const again = await confirmSend(app, { ...payment, coin: 1 });
        await hear(() => one.answer(answers.unknown()));
        expect(app.router.state.location.pathname).toBe(RouteUrls.SendBtcConfirmation);
        expect(message()).toContain(one.txid);
        await hear(() => again.answer(answers.sent(again.txid)));
        await waitFor(() =>
          expect(app.router.state.location.pathname).toBe(`/sent/btc/${again.txid}`)
        );
        expect(message()).toContain(one.txid);
      });
    });

    it.each(['account', 'network'])(
      'names the one it was sent from when the %s is switched while it is sent',
      async switched => {
        const { app, answer } = await sendOnItsWay();
        const { userSwitchesAccount } = await import('@app/store/active/active.slice');
        const { networksActions } = await import('@app/store/networks/networks.actions');
        const { selectCurrentAccount } = await import(
          '@app/store/software-keys/software-key.selectors'
        );
        const { fingerprint } = selectCurrentAccount(app.store.getState());
        act(() => {
          app.store.dispatch(
            switched === 'account'
              ? userSwitchesAccount({ fingerprint, accountIndex: 1 })
              : networksActions.changeNetwork('testnet4')
          );
        });
        await ended();
        await act(async () => {
          answer(answers.unknown());
          await Promise.resolve();
        });
        if (switched === 'network') {
          // The router is made anew for another network, so the window is loaded once more.
          await ended();
          await closeApp();
          await openApp();
        }
        await waitFor(() => expect(document.body.textContent).toContain(told.unknown));
        expect(document.body.textContent).toContain(elsewhere);
      }
    );
  });

  describe.each(['index', 'popup'])('a higher fee from %s.html', page => {
    const told = 'The transaction may have been sent. Check your activity before you try again.';

    /** The payment address of the first account. */
    function ownAddress() {
      const { publicKey } = HDKey.fromMasterSeed(mnemonicToSeedSync(words)).derive(
        "m/84'/0'/0'/0/0"
      );
      if (!publicKey) throw new Error('The key has no public key');
      return btc.p2wpkh(publicKey).address ?? '';
    }

    /** Raises the fee of a waiting transaction; the service worker has the new one. */
    async function raiseOnItsWay() {
      const order = Promise.withResolvers<{ rawTx: string; answer(): void }>();
      answerPort = (message, reply) => {
        const { kind, order: sent } = Object(message);
        if (kind === 'touched') reply({ kind, held: [], freed: [] });
        if (kind !== 'send') return;
        const answer = { result: 'unknown', detail: 'no answer' };
        order.resolve({ rawTx: sent.rawTx, answer: () => reply({ kind, answer }) });
      };
      isRaising = true;
      const app = await lockedApp(`/${page}.html#/`);
      await unlock();
      const own = ownAddress();
      const recipient = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
      const waiting = {
        ...btcTx,
        fee: 1_000,
        vin: [
          { txid: 'ab'.repeat(32), vout: 1, prevout: { scriptpubkey_address: own, value: 80_000 } },
        ],
        vout: [
          { scriptpubkey_address: recipient, value: 30_000 },
          { scriptpubkey_address: own, value: 49_000 },
        ],
      };
      await act(() => app.router.navigate(RouteUrls.IncreaseBtcFee, { state: { btcTx: waiting } }));
      fireEvent.click(await screen.findByRole('button', { name: 'Raise the fee' }));
      // The coins are not known in this window, so it asks before it sends.
      fireEvent.click(await screen.findByRole('button', { name: 'I understand, continue' }));
      const { rawTx, answer } = await order.promise;
      async function answerNow() {
        await act(async () => {
          answer();
          await Promise.resolve();
        });
      }
      return { app, txid: btc.Transaction.fromRaw(hexToBytes(rawTx)).id, answerNow };
    }
    async function expectTold({ router }: OpenApp, txid: string) {
      const message = await screen.findByTestId('kept-toast');
      expect(message.textContent).toBe(`${told}${txid}Close`);
      await ended();
      expect(router.state.location.pathname).toBe(RouteUrls.Home);
      expect(passwordField()).toBeNull();
    }

    it('tells its result after the password when it came at the password page', async () => {
      const { app, txid, answerNow } = await raiseOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await answerNow();
      await expectAsked(app);
      expect(document.body.textContent).not.toContain(told);
      await unlock();
      await expectTold(app, txid);
    });

    it('tells its result that comes after the password', async () => {
      const { app, txid, answerNow } = await raiseOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await answerNow();
      await expectTold(app, txid);
    });

    it('tells its result in a wallet that stays open, and again after a lock', async () => {
      const { app, txid, answerNow } = await raiseOnItsWay();
      await answerNow();
      await expectTold(app, txid);
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await expectTold(app, txid);
    });
  });

  describe('a request of a site', () => {
    const request = '#/sign-psbt?requestId=7&hex=00&origin=https%3A%2F%2Fcat21.space';

    it('opens after the password in the window that was loaded with it', async () => {
      await lockedApp(`/popup.html${request}`);
      expect(window.location.hash).toBe(`#${RouteUrls.Unlock}`);
      await unlock();
      // Its PSBT is none, which the page of the request finds out by itself.
      expect(opened.visited).toEqual([RouteUrls.Unlock, '/sign-psbt', RouteUrls.RequestError]);
      expect(reloaded.from).toEqual([]);
    });

    it('is read anew, so its window is loaded again, when it was loaded at the password page', async () => {
      await lockedApp(`/popup.html${request}`);
      await closeApp();
      const again = await openApp();
      await expectAsked(again);
      await unlock();
      expect(reloaded.from).toEqual([request]);
    });
  });
});
