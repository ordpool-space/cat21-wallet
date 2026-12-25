import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearChromeStorage, readUnlock, removeLeftOver } from './goes-with-wallet';
import { SPEND_LEDGER_KEY } from './spend-ledger-key';
import { WALLET_ID_KEY } from './wallet-of-window';

function stubLocalStorage(initial: Record<string, unknown>) {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn((key: string | string[] | null) => {
          if (key === null) return Promise.resolve(Object.fromEntries(store));
          return Promise.resolve(
            Object.fromEntries(
              [key]
                .flat()
                .filter(name => store.has(name))
                .map(name => [name, store.get(name)])
            )
          );
        }),
        remove: vi.fn((keys: string[]) => {
          for (const k of keys) store.delete(k);
          return Promise.resolve();
        }),
        set: vi.fn(() => Promise.reject(new Error('sign-out never writes'))),
        clear: vi.fn(() => Promise.reject(new Error('sign-out never clears the ledger'))),
      },
      session: { get: () => Promise.resolve({}), remove: () => Promise.resolve() },
    },
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('clearChromeStorage (sign-out)', () => {
  it("clears the wallet's storage but keeps the agent's spend ledger", async () => {
    const ledger = {
      carriedOver: true,
      accounts: { 'e87a850b:0': { dayKey: '2026-12-12', sats: 900 } },
    };
    const store = stubLocalStorage({
      'persist:root': { wallets: {} },
      [WALLET_ID_KEY]: 'one',
      [SPEND_LEDGER_KEY]: ledger,
    });
    await clearChromeStorage('one');
    expect([...store.keys()]).toEqual([SPEND_LEDGER_KEY]);
    expect(store.get(SPEND_LEDGER_KEY)).toEqual(ledger);
  });

  it('leaves nothing when there is no ledger', async () => {
    const store = stubLocalStorage({ 'persist:root': { wallets: {} }, [WALLET_ID_KEY]: 'one' });
    await clearChromeStorage('one');
    expect(store.size).toBe(0);
  });
});

describe('the session', () => {
  const root = { wallets: { ids: ['a'], entities: { a: {} } } };
  const unlock = { encryptionKey: 'key', walletUnlocked: true, walletUnlockId: 'one:this unlock' };

  function start(local: Record<string, unknown>, session: Record<string, unknown>) {
    const browser = browserStorage({ local: { 'persist:root': root, ...local }, session });
    vi.stubGlobal('chrome', { storage: browser.chromeStorage });
    Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
    return browser;
  }

  it('is unlocked for the wallet its unlock names', async () => {
    start({ [WALLET_ID_KEY]: 'one' }, { ...unlock, other: 1 });
    expect(await readUnlock()).toEqual(unlock);
  });

  it.each([
    ['another wallet is stored', { [WALLET_ID_KEY]: 'two' }, unlock],
    ['the id of the other one begins with its own', { [WALLET_ID_KEY]: 'on' }, unlock],
    ['the stored wallet has no id', {}, unlock],
    ['the stored id is damaged', { [WALLET_ID_KEY]: 1 }, unlock],
    ['the unlock names no wallet', { [WALLET_ID_KEY]: 'one' }, { ...unlock, walletUnlockId: 'x' }],
    ['the unlock has no id', { [WALLET_ID_KEY]: 'one' }, { ...unlock, walletUnlockId: 1 }],
  ])('is locked when %s', async (_label, local, session) => {
    start(local, session);
    expect(await readUnlock()).toEqual({});
  });

  it('is locked while nobody can say which wallet is stored', async () => {
    const browser = start({ [WALLET_ID_KEY]: 'one' }, unlock);
    browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    expect(await readUnlock()).toEqual({});
  });

  it('loses at the start of a window what is of another wallet, and keeps the rest', async () => {
    const own = {
      'form-state-2': { walletId: 'two' },
      'cat21-request-b': { walletId: 'two' },
      'cat21:spent-coins': 'notes',
    };
    const others = { 'form-state-1': { walletId: 'one' }, 'cat21-request-a': { walletId: 'one' } };
    const browser = start(
      { [WALLET_ID_KEY]: 'two', logs: null, [SPEND_LEDGER_KEY]: { sats: 9 } },
      { ...unlock, ...own, ...others }
    );
    await removeLeftOver();
    expect(browser.session.all()).toEqual(own);
    expect(browser.local.all()).toEqual({
      'persist:root': root,
      [WALLET_ID_KEY]: 'two',
      [SPEND_LEDGER_KEY]: { sats: 9 },
    });
    const now = { ...unlock, walletUnlockId: 'two:an unlock' };
    await browser.session.put(now);
    await removeLeftOver();
    expect(browser.session.all()).toEqual({ ...own, ...now });
  });
});
