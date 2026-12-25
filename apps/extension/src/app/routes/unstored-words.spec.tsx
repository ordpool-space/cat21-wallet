// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: a page shows an address, or asks for one, only of a wallet that this window stored
 *         or read at its start
 */
import '@tests/unit/jsdom-bytes';

import type { RouteObject } from 'react-router';

import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { answerAtOnce, loadPasswordWorker } from '@tests/unit/password-worker';
import { tabsAtWork } from '@tests/unit/tab-work';
import http from 'node:http';
import https from 'node:https';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InternalMethods } from '@shared/message-types';
import { RouteUrls } from '@shared/route-urls';

interface OpenRouter {
  routes: RouteObject[];
  state: {
    location: { pathname: string; state: unknown };
    navigation: { state: string };
    initialized: boolean;
  };
  navigate(path: string, options?: { state: unknown }): Promise<void>;
  subscribe(listener: (state: OpenRouter['state']) => void): void;
}
// As the builds the browser tests run: no query is asked a second time, and none is stored.
vi.hoisted(() => {
  process.env.WALLET_ENVIRONMENT = 'testing';
});
interface Opened {
  routers: OpenRouter[];
  roots: { unmount(): void }[];
  /** The addresses the newest window went to after the one it was opened at, in order. */
  visited: string[];
}
const opened = vi.hoisted<Opened>(() => ({
  routers: [],
  visited: [],
  roots: [],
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
      opened.routers.push(router);
      opened.visited.length = 0;
      router.subscribe(({ location }) => {
        if (opened.visited.at(-1) !== location.pathname) opened.visited.push(location.pathname);
      });
      return router;
    },
}));
vi.mock('@leather.io/ui/styles', () => ({}));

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
let copied: string[] = [];
/** Everything that was in the page at any moment, also what was taken away at once. */
let drawn: string[] = [];
/** Each address whose page gave way to the error page. */
let crashed: string[] = [];
let observer: MutationObserver;

function note({ addedNodes, target }: MutationRecord) {
  for (const node of [...addedNodes, target]) {
    // The receive page draws an address in groups of four, which only its text joins.
    const text = node.textContent ?? '';
    drawn.push(text);
    if ('outerHTML' in node) drawn.push(String(node.outerHTML));
    if (text.includes(crashText)) {
      crashed.push(opened.routers.at(-1)?.state.location.pathname ?? 'no router');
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
  browser = browserStorage();
  asked = [];
  messages = [];
  copied = [];
  drawn = [];
  crashed = [];
  opened.routers.length = 0;
  observer = new MutationObserver(records => records.forEach(note));
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  vi.spyOn(http, 'request').mockImplementation(refuse);
  vi.spyOn(https, 'request').mockImplementation(refuse);
  vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(refuse);
});
afterEach(async () => {
  observer.disconnect();
  await closeApp();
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
    const router = opened.routers.at(-1);
    const isThere = router?.state.initialized !== false;
    const isGoing = router !== undefined && router.state.navigation.state !== 'idle';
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

/** The window goes, once it has ended its work. What it does after that fails the spec. */
async function closeApp() {
  act(() => opened.roots.splice(0).forEach(root => root.unmount()));
  document.getElementById('app')?.remove();
  await waitFor(() => expect(windows.left()).toEqual([]));
  windows.end();
  expect(windows.tooLate).toEqual([]);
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

/** A window of the app at this address, with the wallet and the session the storage has. */
async function openApp(address: string) {
  window.history.replaceState(null, '', address);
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
      connect: () => ({
        postMessage: (message: unknown) => void messages.push(JSON.stringify(message)),
        onMessage: { addListener: () => undefined },
        onDisconnect: { addListener: () => undefined },
      }),
      sendMessage(message: unknown) {
        messages.push(JSON.stringify(message));
        return Promise.resolve();
      },
    },
  });
  const container = document.createElement('div');
  container.id = 'app';
  document.body.append(container);
  opened.routers.length = 0;
  const { storage } = await import('@shared/storage/storage-driver');
  const work = windows.open({ name: address, storage });
  const { persistor, store } = await import('@app/store');
  const { storedPartOf } = await import('@shared/storage/redux-persist');
  work.follow({ store, persistor, storedPartOf: state => storedPartOf({ ...state }) });
  const { queryClient } = await import('@app/common/persistence');
  queries = queryClient;
  await import('@app/index');
  await vi.waitFor(() => expect(opened.routers).not.toHaveLength(0), limit);
  await ended();
  const router = opened.routers.at(-1);
  if (!router) throw new Error('The app has no router');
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

async function expectHomePage() {
  await screen.findAllByTestId(HomePageSelectors.HomePageContainer);
  await screen.findAllByTestId(SettingsSelectors.CurrentAccountDisplayName);
  expect(screen.getAllByTestId(HomePageSelectors.HomePageContainer)).toHaveLength(1);
  expect(screen.getAllByTestId(SettingsSelectors.CurrentAccountDisplayName)).not.toHaveLength(0);
  expect(crashedPages()).toEqual([]);
}

/** A window opened over a stored wallet whose key the browser session does not have. */
async function lockedApp(address: string, session: Record<string, unknown> = {}) {
  const maker = await openApp('/index.html#/');
  await makeWords(maker);
  await storeWords(maker);
  await closeApp();
  await browser.session.put(session);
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

  async function paste(phrase: string) {
    const input = await screen.findByTestId('mnemonic-input-1');
    input.focus();
    fireEvent.paste(input, { clipboardData: { getData: () => phrase } });
    await waitFor(() => {
      const isAsking = screen.queryByText('Remove and restore') !== null;
      const { pathname } = opened.routers.at(-1)?.state.location ?? {};
      expect(isAsking || pathname === RouteUrls.SetPassword).toBe(true);
    });
    await ended();
  }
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
      async enter({ router }: OpenApp) {
        await act(() => router.navigate(RouteUrls.ForgotPassword));
        await paste(otherWords);
        for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
        fireEvent.click(screen.getByRole('button', { name: 'Remove and restore' }));
        await waitFor(() => expect(router.state.location.pathname).toBe(RouteUrls.SetPassword));
      },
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
    fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
    await waitFor(() =>
      expect(opened.routers.at(-1)?.state.location.pathname).not.toBe(RouteUrls.Unlock)
    );
    await ended();
  }

  it.each([
    '/index.html#/',
    '/index.html#/no-such-page',
    `/index.html#${RouteUrls.Settings}`,
    '/index.html#/receive/btc',
    '/index.html#/send/btc',
    '/popup.html#/',
  ])('asks for the password once at %s, and opens the home page after it', async address => {
    const { router } = await lockedApp(address);
    expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
    await unlock();
    expect(opened.visited).toEqual([RouteUrls.Unlock, RouteUrls.Home]);
    await expectHomePage();
  });

  it('asks in the popup too, and the send form begun there comes back whole', async () => {
    const begun = { symbol: 'btc', recipient: 'the recipient typed before', amount: '0.0123' };
    const { router } = await lockedApp('/popup.html#/', { 'form-state-7': begun });
    expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
    expect(browser.session.all()['form-state-7']).toEqual(begun);
    await unlock();
    expect(router.state.location.pathname).toBe('/send/btc');
    expect(router.state.location.state).toEqual(begun);
  });
});
