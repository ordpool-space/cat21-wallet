/** The app in a window of jsdom, as `app/index.tsx` starts it, and a stored wallet to open it over. */
import '@tests/unit/jsdom-bytes';

import { type RouteObject, useLocation } from 'react-router';

import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { connectToLimits, limitsOf } from '@tests/unit/limits-port';
import { answerAtOnce, loadPasswordWorker } from '@tests/unit/password-worker';
import { openWindow } from '@tests/unit/scrolled-window';
import { tabsAtWork } from '@tests/unit/tab-work';
import http from 'node:http';
import https from 'node:https';
import { afterAll, afterEach, beforeEach, expect, vi } from 'vitest';

import { CAT21_LIMITS_PORT } from '@shared/cat21-limits-messages';
import { RouteUrls } from '@shared/route-urls';

import type { OriginalRead } from '@app/features/dialogs/transaction-action-dialog/hooks/read-original';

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
export { opened, reloaded };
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
    function useBumpCheck(_: string, read: OriginalRead | { status: 'reading' }) {
      const { payment, publicKey, keyOrigin } = useCurrentAccountNativeSegwitIndexZeroPayer();
      if (read.status !== 'read') return { state: { status: 'checking' } };
      const { original } = read;
      const paidSats = original.outputs.reduce((sum, { valueSats }) => sum + valueSats, 0);
      // The transaction of the test has one coin, which pays its outputs and its fee.
      const inputs = original.inputs.map(({ txid, vout }) => ({
        txid,
        vout,
        valueSats: paidSats + waitingFeeSats,
        script: payment.script,
        publicKey,
        keyOrigin,
      }));
      const evicted = { status: 'known', descendants: [], feeSats: 0 };
      const originalFeeSats = waitingFeeSats;
      const answer = { status: 'allowed', original, originalFeeSats, inputs, evicted };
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
      const { onSubmit, originalFeeSats } = useBtcIncreaseFee(useLocation().state.txid);
      if (originalFeeSats === null) return null;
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

export const password = 'the first passphrase with 9 Words!';
/** BIP39 reference vector. */
export const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
export const otherWords =
  'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
/**
 * Two characters after "bc1q" or "bc1p" are enough, so the start of an address counts too, and so
 * does the start of an extended key. A salt or an encrypted key has hex digits alone, and neither
 * "q" nor "p" is one.
 */
export const addressLike =
  /(?:bc1[qp]|BC1[QP])[a-zA-Z0-9]{2,}|[xz]pub[a-zA-Z0-9]{3,}|\bSP[0-9A-Z]{6,}/gu;
/** A pending transaction, which the activity list names to the page that raises its fee. */
export const waitingTxid = '77'.repeat(32);
/** What the one coin of a transaction pays in fees, for `replaceFeeDialog`. */
export const waitingFeeSats = 1_000;
// Each wait ends with a state. This only limits it, for a machine that runs many tests at once.
const limit = { timeout: 30_000 };
configure({ asyncUtilTimeout: limit.timeout });

const windows = tabsAtWork();
export const crashText = 'The CAT-21 wallet has crashed';

export let browser: ReturnType<typeof browserStorage>;
/** What the service worker of `browser` reads and writes the spending limits with. */
let limits: ReturnType<typeof limitsOf>;
function startBrowser(initial?: Parameters<typeof browserStorage>[0]) {
  browser = browserStorage(initial);
  limits = limitsOf(browser);
}
export const asked: string[] = [];
/** What went to the service worker, as a message or over a port. */
export const messages: string[] = [];
interface Served {
  /**
   * How the service worker answers each kind of message over a port, except those about the
   * spending limits, which its own code answers from `browser`. A page asks and waits, up to
   * its time limit, so a message of another kind fails the test.
   */
  answers: Record<string, (message: unknown, reply: (answer: unknown) => void) => void>;
  /** What the network has at an address; every other address stays without a network. */
  network(url: string): object | null;
  /** Whether the windows of the test have `replaceFeeDialog`. */
  isRaising: boolean;
}
/** The service worker of a wallet that sent nothing in this browser session. */
export const nothingSent: Served['answers'] = {
  'sent-bytes': (_, reply) => reply({ kind: 'sent-bytes', rawTx: null }),
  'open-sends': (_, reply) => reply({ kind: 'open-sends', lines: [] }),
  'tries-to': (_, reply) => reply({ kind: 'tries-to', tries: { open: [], ended: [] } }),
};
/** What a test sets for its windows. */
export const served: Served = { answers: nothingSent, network: () => null, isRaising: false };
/** The kinds of messages over a port that nobody answers. */
const unanswered: string[] = [];
type OnMessage = (message: object, sender: object, answer: () => void) => void;
/** What listens in the newest window for the messages of the others. */
export const heard: OnMessage[] = [];
/** What went to the page of a site, each with the tab and the document it was for. */
export const answered: unknown[][] = [];
export const copied: string[] = [];
/** Everything that was in the page at any moment, also what was taken away at once. */
export const drawn: string[] = [];
/** Each address whose page gave way to the error page. */
const crashed: string[] = [];
/** Each address whose page closed the window. */
export const closing: string[] = [];
let observer: MutationObserver;

function routerOfWindow() {
  return opened.router;
}
/** The page in the address of the window itself. */
export function pathOfWindow() {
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
export function noteWhatIsLeft() {
  observer.takeRecords().forEach(note);
}
export function addressesDrawn() {
  noteWhatIsLeft();
  return [...new Set(drawn.flatMap(part => part.match(addressLike) ?? []))];
}
export function addressesStored() {
  const all = JSON.stringify([browser.local.all(), browser.session.all()]);
  return [...new Set(all.match(addressLike) ?? [])];
}
export function crashedPages() {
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
  startBrowser();
  asked.length = 0;
  messages.length = 0;
  answered.length = 0;
  served.answers = nothingSent;
  served.network = () => null;
  unanswered.length = 0;
  served.isRaising = false;
  copied.length = 0;
  drawn.length = 0;
  crashed.length = 0;
  closing.length = 0;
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
  try {
    await closeApp();
  } finally {
    restoreFeeDialog();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
  expect(unanswered).toEqual([]);
  // Longer than `closeApp` waits, so the next case never begins beside it.
}, 2 * limit.timeout);
afterAll(() => {
  expect(windows.tooLate).toEqual([]);
});

/** A browser that has just started: its session is empty, and `local` is stored. */
export function newBrowser(local: Record<string, unknown> = {}) {
  startBrowser({ local });
}

async function wait(ms: number) {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });
}

/** Of the open window: how many of its queries have no answer yet. */
let queries: { isFetching(): number } | null = null;
/** Until the window has ended what it began: going to a page, its queries, its steps, its writes. */
export async function ended() {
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

/**
 * The window goes, once it has ended its work. What it does after that fails the spec. One that
 * does not end its work fails its own case and goes too, so the next case begins without it.
 */
export async function closeApp() {
  try {
    act(() => opened.roots.splice(0).forEach(root => root.unmount()));
    document.getElementById('app')?.remove();
    await waitFor(() => expect(windows.left()).toEqual([]));
    windows.end();
    expect(windows.tooLate).toEqual([]);
  } finally {
    windows.leave();
    // A closed window hears nothing any more, and nothing of it stays in the memory.
    listened.splice(0).forEach(end => end());
  }
}

const quietMs = 1000;
/**
 * Until the pages have ended what they began, and have asked nothing for a while after it. The
 * tests of a stored wallet wait in the same way, and there each page asks within this time.
 */
export async function quiet() {
  let before;
  do {
    before = asked.length;
    await ended();
    await wait(quietMs);
  } while (asked.length > before);
}

async function startApp(address?: string) {
  if (address !== undefined) window.history.replaceState(null, '', address);
  if (served.isRaising) replaceFeeDialog();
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
    const url = input instanceof Request ? input.url : String(input);
    const found = served.network(url);
    if (found) return Promise.resolve(Response.json(found));
    return new Promise(() => refuse(url, init?.body ?? ''));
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
  heard.length = 0;
  // Every page is in it as a whole. The observer of sizes is the one above.
  openWindow();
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
    windows: { getCurrent: () => Promise.resolve({ id: 1 }) },
    tabs: {
      query,
      create: () => Promise.resolve({ id: 8 }),
      sendMessage: (...parts: unknown[]) => Promise.resolve(void answered.push(parts)),
    },
    runtime: {
      id: 'cat21',
      getURL: (path: string) => path,
      getManifest: () => ({ version: '0.0.0' }),
      onMessage: {
        addListener: (listener: OnMessage) => void heard.push(listener),
        removeListener: () => undefined,
      },
      connect({ name }: { name: string }) {
        if (name === CAT21_LIMITS_PORT) {
          const port = connectToLimits(limits);
          return {
            ...port,
            postMessage(message: unknown) {
              messages.push(JSON.stringify(message));
              port.postMessage(message);
            },
          };
        }
        const listeners: ((answer: unknown) => void)[] = [];
        return {
          postMessage(message: unknown) {
            messages.push(JSON.stringify(message));
            const kind = String(Object(message).kind);
            if (!Object.hasOwn(served.answers, kind)) return void unanswered.push(kind);
            served.answers[kind](message, answer => listeners.forEach(hear => hear(answer)));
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
        return Promise.resolve({ result: 'done' });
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
  return { store, work };
}

/**
 * A window of the app at this address, with the wallet and the session the storage has. Without
 * an address it is the same entry of the history loaded once more.
 */
export async function openApp(address?: string) {
  const { store } = await startApp(address);
  await vi.waitFor(() => expect(opened.router).not.toBeNull(), limit);
  await ended();
  const router = routerOfWindow();
  if (!router) throw new Error('The app has no router');
  opened.isOpen = true;
  return { router, store };
}
export type OpenApp = Awaited<ReturnType<typeof openApp>>;

/** The page in place of the app, word for word. */
const unreadable =
  'The wallet could not read what is stored in this browser, so it stopped and deleted nothing. Reload to try again. If this message stays, close the browser completely and open it again. Do not remove the extension: that would delete a wallet stored here.';
/** The same for a window that cannot read what is stored: it says so, and shows no app. */
export async function openWithoutState() {
  const { store, work } = await startApp();
  await screen.findByText(unreadable);
  work.hasNoState();
  await ended();
  expect(opened.router).toBeNull();
  return { store, writes: work.writes };
}

function pathsOf(routes: RouteObject[], parent = ''): string[] {
  return routes.flatMap(({ path, children = [] }) => {
    const own = path?.startsWith('/') ? path : [parent, path].filter(Boolean).join('/');
    return [...(path === undefined ? [] : [own]), ...pathsOf(children, own)];
  });
}
/** Each address of the route table once, a parameter filled with its name. */
export function addressesOf({ routes }: OpenRouter) {
  const paths = pathsOf(routes).map(path =>
    `/${path}`
      .replace(/\/\*$/u, path === '*' ? '/no-such-page' : '/')
      .replaceAll(':', '')
      .replace(/^\/+/u, '/')
  );
  return [...new Set(paths)];
}
export async function makeWords({ store }: OpenApp, secretKey = words) {
  const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
  act(() => void store.dispatch(inMemoryKeyActions.generateWalletKey(secretKey)));
}
/** As the wallet is in the window and in the storage once a password is set. */
export async function storeWords({ store }: OpenApp, secretKey = words) {
  const { encryptMnemonic } = await import('@shared/crypto/mnemonic-encryption');
  const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
  const { userAddsWallet } = await import('@leather.io/state/wallet');
  const { keySlice } = await import('@app/store/software-keys/software-key.slice');
  answerAtOnce();
  const { encryptedSecretKey, salt } = await encryptMnemonic({ secretKey, password });
  const fingerprint = getMnemonicRootKeyFingerprint(secretKey);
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

export async function paste(phrase: string) {
  const input = await screen.findByTestId('mnemonic-input-1');
  input.focus();
  fireEvent.paste(input, { clipboardData: { getData: () => phrase } });
  await waitFor(() => {
    const isAsking = screen.queryByText('Remove and restore') !== null;
    expect(isAsking || pathOfWindow() === RouteUrls.SetPassword).toBe(true);
  });
  await ended();
}
export async function restoreOther({ router }: OpenApp) {
  await act(() => router.navigate(RouteUrls.ForgotPassword));
  await paste(otherWords);
  for (const box of await screen.findAllByRole('checkbox')) fireEvent.click(box);
  fireEvent.click(screen.getByRole('button', { name: 'Remove and restore' }));
  await waitFor(() => expect(router.state.location.pathname).toBe(RouteUrls.SetPassword));
}

export async function expectHomePage() {
  await screen.findAllByTestId(HomePageSelectors.HomePageContainer);
  await screen.findAllByTestId(SettingsSelectors.CurrentAccountDisplayName);
  expect(screen.getAllByTestId(HomePageSelectors.HomePageContainer)).toHaveLength(1);
  expect(screen.getAllByTestId(SettingsSelectors.CurrentAccountDisplayName)).not.toHaveLength(0);
  expect(crashedPages()).toEqual([]);
}

/** What a window left in the browser that stored the wallet and was closed. */
let stored: ReturnType<typeof browser.local.all> | null = null;
/** A window opened over a stored wallet whose key the browser session does not have. */
export async function lockedApp(
  address: string,
  session: () => Record<string, unknown> | Promise<Record<string, unknown>> = () => ({})
) {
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
  await browser.session.put(await session());
  opened.entries = window.history.length;
  const app = await openApp(address);
  await waitFor(() => {
    expect(app.router.state.location.pathname).toBe(RouteUrls.Unlock);
    expect(screen.queryByTestId(SettingsSelectors.EnterPasswordInput)).not.toBeNull();
  });
  await ended();
  return app;
}

export const ROOT = 'persist:root';
export const nextFingerprint = '0a1b2c3d';
const nextWallet = {
  active: { account: { fingerprint: nextFingerprint, accountIndex: 0 } },
  wallets: {
    ids: [nextFingerprint],
    entities: { [nextFingerprint]: { fingerprint: nextFingerprint, type: 'software' } },
  },
  softwareKeys: {
    ids: [nextFingerprint],
    entities: {
      [nextFingerprint]: { type: 'software', id: nextFingerprint, encryptedSecretKey: 'ab' },
    },
    salt: 'cd',
  },
};

/** What another window does to the storage. */
export const ways = {
  'was replaced': () => browser.local.put({ [ROOT]: nextWallet }),
  'was removed': () => browser.chromeStorage.local.remove(ROOT),
};

export async function unlock() {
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

/** One press of an approve button, once it can be pressed. */
export async function press(name: string) {
  const button = await screen.findByRole<HTMLButtonElement>('button', { name });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button, { detail: 1 });
}

export function passwordField() {
  return screen.queryByTestId(SettingsSelectors.EnterPasswordInput);
}
export async function expectAsked({ router }: OpenApp) {
  await waitFor(() => {
    expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
    expect(passwordField()).not.toBeNull();
  });
  await ended();
}
/** As the lock of the settings and of another window leaves the store of this one. */
export async function loseKey(app: OpenApp) {
  const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
  act(() => void app.store.dispatch(inMemoryKeyActions.lockWallet()));
}

/** What a page has for itself alone. */
export const secret = 'only for the page itself';
