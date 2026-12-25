// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: a page shows an address, or asks for one, only of a wallet that this window stored
 *         or read at its start
 */
import '@tests/unit/jsdom-bytes';

import type { RouteObject } from 'react-router';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { answerAtOnce, loadPasswordWorker } from '@tests/unit/password-worker';
import http from 'node:http';
import https from 'node:https';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

interface OpenRouter {
  routes: RouteObject[];
  state: { location: { pathname: string; state: unknown } };
  navigate(path: string): Promise<void>;
}
const opened = vi.hoisted<{ routers: OpenRouter[] }>(() => ({ routers: [] }));
vi.mock('@sentry/react', async original => ({
  ...(await original<object>()),
  wrapCreateBrowserRouterV7:
    (create: (...parts: unknown[]) => OpenRouter) =>
    (...parts: unknown[]) => {
      const router = create(...parts);
      opened.routers.push(router);
      return router;
    },
}));
vi.mock('@leather.io/ui/styles', () => ({}));

const password = 'the first passphrase with 9 Words!';
/** BIP39 reference vector. */
const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
/** Also a shortened address or the start of an extended key counts. */
const addressLike = /\b(?:bc1[a-z0-9]{3,}|[xz]pub[a-z0-9]{3,}|SP[0-9A-Z]{6,})/giu;

let browser: ReturnType<typeof browserStorage>;
let asked: string[] = [];
let messages: string[] = [];
let copied: string[] = [];
/** Everything that was in the page at any moment, also what was taken away at once. */
let drawn: string[] = [];
let observer: MutationObserver;

function note({ addedNodes, target }: MutationRecord) {
  for (const node of [...addedNodes, target]) {
    drawn.push('outerHTML' in node ? String(node.outerHTML) : (node.textContent ?? ''));
  }
}
function addressesDrawn() {
  observer.takeRecords().forEach(note);
  return [...new Set(drawn.flatMap(html => html.match(addressLike) ?? []))];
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
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  observer.disconnect();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function wait(ms: number) {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });
}

/** A window of the app at this address, with the wallet and the session the storage has. */
async function openApp(address: string) {
  window.history.replaceState(null, '', address);
  await loadPasswordWorker();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  vi.stubGlobal('fetch', async (input: unknown, init?: { body?: unknown }) =>
    refuse(input instanceof Request ? input.url : String(input), init?.body ?? '')
  );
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
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  function requestIdleCallback(run: () => void) {
    return setTimeout(run, 0);
  }
  vi.stubGlobal('requestIdleCallback', requestIdleCallback);
  vi.stubGlobal('ResizeObserver', ResizeObserver);
  // The window of the setup is not the global scope of the test.
  Object.assign(window, {
    requestIdleCallback,
    ResizeObserver,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  vi.stubGlobal('chrome', {
    ...chrome,
    storage: browser.chromeStorage,
    tabs: { query: async () => [{ id: 7 }], create: async () => ({ id: 8 }) },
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
      sendMessage: async (message: unknown) => void messages.push(JSON.stringify(message)),
    },
  });
  const { restoreWalletSession } = await import('@app/store/session-restore');
  const { store } = await import('@app/store');
  const { App } = await import('@app/app');
  await restoreWalletSession();
  const before = opened.routers.length;
  render(<App />);
  await vi.waitFor(() => expect(opened.routers.length).toBeGreaterThan(before));
  await wait(50);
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
async function visitAll({ router }: OpenApp) {
  for (const path of addressesOf(router)) {
    await act(() => router.navigate(path));
    await wait(20);
  }
  await wait(500);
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
  await act(async () => {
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
  await vi.waitFor(() =>
    expect(JSON.stringify(browser.local.all()['persist:root'])).toContain(encryptedSecretKey)
  );
}

describe('a Secret Key this window has not stored', { timeout: 180_000 }, () => {
  it('has no address on any page, and nothing is asked for one', async () => {
    const app = await openApp('/index.html#/');
    const paths = addressesOf(app.router);
    expect(paths).toEqual(
      expect.arrayContaining(['/receive/btc', '/send/btc', '/send/btc/confirm', '/get-addresses'])
    );
    // What the pages ask for without any Secret Key.
    await visitAll(app);
    const askedWithout = new Set(asked);
    asked = [];

    await makeWords(app);
    await act(() => app.router.navigate(RouteUrls.BackUpSecretKey));
    expect(screen.getAllByTestId(OnboardingSelectors.SecretKey)).not.toHaveLength(0);
    await visitAll(app);

    expect(addressesDrawn()).toEqual([]);
    expect(asked.filter(request => !askedWithout.has(request))).toEqual([]);
    expect(messages.join('\n').match(addressLike)).toBeNull();
    expect(copied).toEqual([]);
    await act(() => app.router.navigate(RouteUrls.BackUpSecretKey));
    expect(
      screen.getAllByTestId(OnboardingSelectors.SecretKey).map(({ textContent }) => textContent)
    ).toEqual(words.split(' '));
  });

  it('has its addresses on the same pages once this window has stored it', async () => {
    const app = await openApp('/index.html#/');
    await makeWords(app);
    await storeWords(app);
    const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
      '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
    );
    const { address } = getNativeSegwitMainnetAddressFromMnemonic(words)(0);
    await act(() => app.router.navigate('/receive/btc'));
    await wait(100);
    expect(addressesDrawn()).toContain(address);
    asked = [];
    await act(() => app.router.navigate('/send/btc'));
    await wait(500);
    expect(asked.join('\n')).toMatch(addressLike);
  });
});

describe('a locked wallet this window read at its start', { timeout: 60_000 }, () => {
  const formState = 'form-state-7';
  const begun = { symbol: 'btc', recipient: 'the recipient typed before', amount: '0.0123' };

  async function lockedApp(address: string) {
    const maker = await openApp('/index.html#/');
    await makeWords(maker);
    await storeWords(maker);
    cleanup();
    await browser.session.put({ [formState]: begun });
    return openApp(address);
  }
  async function unlock() {
    answerAtOnce();
    fireEvent.change(await screen.findByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: password },
    });
    fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
    await wait(700);
  }

  it.each([RouteUrls.Settings, '/receive/btc', '/send/btc'])(
    'asks for the password at %s in a tab, and opens the home page after it',
    async path => {
      const { router } = await lockedApp(`/index.html#${path}`);
      expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
      await unlock();
      expect(router.state.location.pathname).toBe(RouteUrls.Home);
    }
  );

  it('asks in the popup too, and the send form begun there comes back whole', async () => {
    const { router } = await lockedApp('/popup.html#/');
    expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
    expect(browser.session.all()[formState]).toEqual(begun);
    await unlock();
    expect(router.state.location.pathname).toBe('/send/btc');
    expect(router.state.location.state).toEqual(begun);
  });
});
