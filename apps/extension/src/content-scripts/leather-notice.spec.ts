// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { installLeatherNotice } from './leather-notice';

type NoticeStorage = Parameters<typeof installLeatherNotice>[1];

/** The text the maintainer approved, word for word. */
const LEATHER_NOTICE_TEXT =
  "CAT-21 wallet: This site is connecting to Leather. CAT-21 wallet speaks Leather's Bitcoin interface, so it works with Bitcoin sites built for Leather. Both wallets are active right now, so CAT-21 wallet gives way to Leather. To use CAT-21 wallet here instead, turn off Leather in your browser's extension settings.";

/** Leather's legacy DOM events (older Leather releases). */
const LEATHER_LEGACY_EVENTS = [
  'hiroWalletStacksAuthenticationRequest',
  'hiroWalletSignatureRequest',
  'hiroWalletStructuredDataSignatureRequest',
  'hiroWalletStacksTransactionRequest',
  'hiroWalletPsbtRequest',
];

/** The detail of Leather's provider request: a JSON-RPC envelope. */
const LEATHER_REQUEST = { jsonrpc: '2.0', id: 'x', method: 'getAddresses', params: {} };

/** Where "Don't show again" is kept in chrome.storage.local. */
const LEATHER_NOTICE_HIDDEN_KEY = 'cat21LeatherNoticeHidden';

function memoryStorage(initial: Record<string, unknown> = {}) {
  const items: Record<string, unknown> = { ...initial };
  const storage: NoticeStorage = {
    get: key => Promise.resolve(key in items ? { [key]: items[key] } : {}),
    set: next => {
      Object.assign(items, next);
      return Promise.resolve();
    },
  };
  return { storage, items };
}

function noticeRoot(): ShadowRoot | null {
  return document.querySelector('[data-cat21-leather-notice]')?.shadowRoot ?? null;
}

function button(label: string): HTMLButtonElement {
  const found = [...(noticeRoot()?.querySelectorAll('button') ?? [])].find(
    b => b.textContent === label
  );
  // The shadow root's elements come from the document's own window.
  const view = found?.ownerDocument.defaultView;
  if (found === undefined || !view || !(found instanceof view.HTMLButtonElement)) {
    throw new Error(`no button ${label}`);
  }
  return found;
}

const uninstalls: (() => void)[] = [];
function install(storage: NoticeStorage) {
  uninstalls.push(installLeatherNotice(document, storage));
}

/** Lets the storage read and the render that follows it settle. */
function settle() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

afterEach(() => {
  for (const uninstall of uninstalls.splice(0)) uninstall();
  document.querySelectorAll('[data-cat21-leather-notice]').forEach(n => n.remove());
});

describe('the Leather notice', () => {
  it('shows the notice, with exactly its text, on a Leather request', async () => {
    const { storage } = memoryStorage();
    install(storage);
    document.dispatchEvent(new CustomEvent('request', { detail: LEATHER_REQUEST }));
    await settle();
    expect(noticeRoot()?.querySelector('.text')?.textContent).toBe(LEATHER_NOTICE_TEXT);
    expect(button("Don't show again")).toBeTruthy();
    expect(button('×').getAttribute('aria-label')).toBe('Close');
  });

  it.each(LEATHER_LEGACY_EVENTS)('shows it on Leather’s legacy event %s too', async name => {
    install(memoryStorage().storage);
    document.dispatchEvent(new CustomEvent(name, { detail: {} }));
    await settle();
    expect(noticeRoot()).not.toBeNull();
  });

  it('shows nothing for a request event without Leather’s JSON-RPC envelope', async () => {
    install(memoryStorage().storage);
    document.dispatchEvent(new CustomEvent('request', { detail: { action: 'page-own' } }));
    document.dispatchEvent(new Event('request'));
    await settle();
    expect(document.querySelector('[data-cat21-leather-notice]')).toBeNull();
  });

  it('shows nothing for the CAT-21 wallet’s own request event', async () => {
    install(memoryStorage().storage);
    document.dispatchEvent(new CustomEvent('cat21WalletRequest', { detail: {} }));
    await settle();
    expect(document.querySelector('[data-cat21-leather-notice]')).toBeNull();
  });

  it('shows one notice for many requests', async () => {
    install(memoryStorage().storage);
    document.dispatchEvent(new CustomEvent('request', { detail: LEATHER_REQUEST }));
    document.dispatchEvent(new CustomEvent('hiroWalletPsbtRequest', { detail: {} }));
    await settle();
    expect(document.querySelectorAll('[data-cat21-leather-notice]')).toHaveLength(1);
  });

  it('"×" closes it for this page only and stores nothing', async () => {
    const { storage, items } = memoryStorage();
    install(storage);
    document.dispatchEvent(new CustomEvent('request', { detail: LEATHER_REQUEST }));
    await settle();
    button('×').click();
    expect(noticeRoot()).toBeNull();
    expect(items).toEqual({});
  });

  it('"Don\'t show again" closes it and stores the choice, which a new page load honours', async () => {
    const { storage, items } = memoryStorage();
    install(storage);
    document.dispatchEvent(new CustomEvent('request', { detail: LEATHER_REQUEST }));
    await settle();
    button("Don't show again").click();
    // The notice goes once the choice is stored.
    await settle();
    expect(noticeRoot()).toBeNull();
    expect(items).toEqual({ [LEATHER_NOTICE_HIDDEN_KEY]: true });

    // A new page load: the content script runs again with the stored choice.
    install(storage);
    document.dispatchEvent(new CustomEvent('request', { detail: LEATHER_REQUEST }));
    await settle();
    expect(document.querySelector('[data-cat21-leather-notice]')).toBeNull();
  });

  it('"Don\'t show again" keeps the notice until the choice is stored', async () => {
    const pendingStores: (() => void)[] = [];
    const slowStorage: NoticeStorage = {
      get: () => Promise.resolve({}),
      set: () =>
        new Promise<void>(resolve => {
          pendingStores.push(resolve);
        }),
    };
    install(slowStorage);
    document.dispatchEvent(new CustomEvent('request', { detail: LEATHER_REQUEST }));
    await settle();
    button("Don't show again").click();
    await settle();
    expect(noticeRoot()).not.toBeNull();
    for (const finish of pendingStores) finish();
    await settle();
    expect(noticeRoot()).toBeNull();
  });

  it('shows the notice when the stored choice cannot be read', async () => {
    const failing: NoticeStorage = {
      get: () => Promise.reject(new Error('storage unavailable')),
      set: () => Promise.resolve(),
    };
    install(failing);
    document.dispatchEvent(new CustomEvent('request', { detail: LEATHER_REQUEST }));
    await settle();
    expect(noticeRoot()).not.toBeNull();
  });
});
