import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { freshLimits } from '@tests/unit/fresh-limits';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY, agentModeOffKey } from './agent-limits-keys';
import { clearChromeStorage, readUnlock, removeLeftOver } from './goes-with-wallet';
import { OWN_SENDS_KEY, SEND_AGAIN_KEY } from './own-sends-keys';
import { SENT_TRANSACTIONS_KEY } from './sent-transactions-key';
import { SPEND_LEDGER_DAMAGED_KEY, SPEND_LEDGER_KEY } from './spend-ledger-key';
import { READ_LIMIT_MS, walletIdOf, whileWalletIs } from './wallet-of-window';

const root = storedRoot();
const WALLET_ID = walletIdOf(root);
const another = storedRoot({ wallet: 'two' });
const OTHER_ID = walletIdOf(another);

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
        set: vi.fn((items: Record<string, unknown>) => {
          const others = Object.keys(items).filter(
            name => name !== AGENT_LIMITS_KEY && name !== AGENT_LIMITS_MOVED_KEY
          );
          if (others.length > 0) throw new Error(`sign-out never writes ${others.join()}`);
          for (const [name, value] of Object.entries(items)) store.set(name, value);
          return Promise.resolve();
        }),
        clear: vi.fn(() => Promise.reject(new Error('sign-out never clears the ledger'))),
      },
      session: { get: () => Promise.resolve({}), remove: () => Promise.resolve() },
    },
  });
  return store;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('clearChromeStorage (sign-out)', () => {
  it("clears the wallet's storage but keeps the agent's spend ledger", async () => {
    const ledger = {
      carriedOver: true,
      accounts: { 'e87a850b:0': { dayKey: '2026-12-12', sats: 900 } },
    };
    const store = stubLocalStorage({
      'persist:root': root,
      [SPEND_LEDGER_KEY]: ledger,
    });
    await clearChromeStorage(WALLET_ID);
    expect([...store.keys()].sort()).toEqual([
      AGENT_LIMITS_KEY,
      AGENT_LIMITS_MOVED_KEY,
      SPEND_LEDGER_KEY,
    ]);
    expect(store.get(SPEND_LEDGER_KEY)).toEqual(ledger);
  });

  it('keeps a damaged ledger and the day it was found on', async () => {
    const kept = {
      [SPEND_LEDGER_KEY]: 'corrupt',
      [SPEND_LEDGER_DAMAGED_KEY]: { day: '2026-12-12' },
    };
    const store = stubLocalStorage({ 'persist:root': root, ...kept });
    await clearChromeStorage(WALLET_ID);
    expect(Object.fromEntries(store)).toMatchObject(kept);
    expect(store.has('persist:root')).toBe(false);
  });

  it('the spending limits go with the wallet, in the one place they are read from', async () => {
    const store = stubLocalStorage({
      'persist:root': root,
      [AGENT_LIMITS_KEY]: { accounts: { 'e87a850b:0': {} }, toCheck: ['e87a850b:0'], of: 'one' },
      [AGENT_LIMITS_MOVED_KEY]: 'one',
      [agentModeOffKey('e87a850b:0')]: true,
    });
    await clearChromeStorage(WALLET_ID);
    expect(Object.fromEntries(store)).toEqual(freshLimits);
    expect(store.get(AGENT_LIMITS_MOVED_KEY)).not.toBe('one');
  });

  it('leaves only limits that begin anew when there is no ledger', async () => {
    const store = stubLocalStorage({ 'persist:root': root });
    await clearChromeStorage(WALLET_ID);
    expect([...store.keys()].sort()).toEqual([AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY]);
  });
});

describe('the session', () => {
  const unlock = {
    encryptionKey: 'key',
    walletUnlocked: true,
    walletUnlockId: `${WALLET_ID}:this unlock`,
  };

  function start(stored: unknown, session: Record<string, unknown>) {
    const browser = browserStorage({ local: { 'persist:root': stored }, session });
    vi.stubGlobal('chrome', { storage: browser.chromeStorage });
    Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
    return browser;
  }

  it('is unlocked for the wallet its unlock names', async () => {
    start(root, { ...unlock, other: 1 });
    expect(await readUnlock()).toEqual(unlock);
  });

  const longer = { ...unlock, walletUnlockId: `${WALLET_ID}0:this unlock` };
  const { softwareKeys } = root;
  const damaged = { ...root, softwareKeys: { ...softwareKeys, salt: 7 } };
  const ofDamaged = `${walletIdOf(damaged)}:this unlock`;
  it.each([
    ['another wallet is stored', another, unlock],
    ['its name begins with the one of the stored wallet', root, longer],
    ['no wallet is stored', undefined, unlock],
    ['the stored wallet is damaged', damaged, { ...unlock, walletUnlockId: ofDamaged }],
    ['the unlock names no wallet', root, { ...unlock, walletUnlockId: 'x' }],
    ['the unlock has no id', root, { ...unlock, walletUnlockId: 1 }],
  ])('is locked when %s', async (_label, stored, session) => {
    start(stored, session);
    expect(await readUnlock()).toEqual({});
  });

  it('is locked while nobody can say which wallet is stored', async () => {
    const browser = start(root, unlock);
    browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    expect(await readUnlock()).toEqual({});
  });

  it('loses at the start of a window what is of another wallet, and keeps the rest', async () => {
    const own = {
      'form-state-2': { walletId: OTHER_ID },
      'cat21-request-b': { walletId: OTHER_ID },
      'cat21:spent-coins': 'notes',
    };
    const others = {
      'form-state-1': { walletId: WALLET_ID },
      'cat21-request-a': { walletId: WALLET_ID },
    };
    const browser = start(another, { ...unlock, ...own, ...others });
    await browser.local.put({ logs: null, [SPEND_LEDGER_KEY]: { sats: 9 } });
    await removeLeftOver();
    expect(browser.session.all()).toEqual(own);
    expect(browser.local.all()).toEqual({
      'persist:root': another,
      [SPEND_LEDGER_KEY]: { sats: 9 },
    });
    const now = { ...unlock, walletUnlockId: `${OTHER_ID}:an unlock` };
    await browser.session.put(now);
    await removeLeftOver();
    expect(browser.session.all()).toEqual({ ...own, ...now });
  });

  const otherWords = storedRoot({ fingerprint: '11223344', wallet: 'two' });
  const notKnownYet = storedRoot({ fingerprint: '00000000', wallet: 'two' });
  const again = { [SEND_AGAIN_KEY]: { txid: 'a txid', order: 'a signed transaction' } };
  const payments = {
    [OWN_SENDS_KEY]: { walletId: WALLET_ID, sends: [{ accountId: 'aabbccdd:0' }] },
  };
  it('the payments nobody knows the outcome of go in one step with the wallet', async () => {
    const browser = start(root, { ...unlock, ...payments });
    await clearChromeStorage(WALLET_ID);
    expect(browser.session.all()).toEqual({});
  });

  it('they go, with the one to send again, when another wallet takes the place', async () => {
    const browser = start(root, { ...unlock, ...payments, ...again });
    vi.resetModules();
    const wallet = await import('./wallet-of-window');
    const { goesWithWallet } = await import('./goes-with-wallet');
    await wallet.openStoredWallet();
    wallet.endStart('loaded');
    await wallet.replaceStoredWallet(another, {
      replacedId: walletIdOf(root) ?? '',
      other: goesWithWallet,
      beforeWrite: () => undefined,
    });
    expect(browser.session.all()).toEqual({});
  });

  it('they go with a session nobody can list', async () => {
    const browser = start(root, { ...unlock, ...payments });
    browser.session.before.set('get', () => Promise.reject(new Error('IO error')));
    await clearChromeStorage(WALLET_ID);
    browser.session.before.delete('get');
    expect(browser.session.all()).toEqual({});
  });

  it.each([
    ['go at the start of a window when they are of another wallet', otherWords, false],
    ['go when no wallet is stored', undefined, false],
    ['stay when they are of the stored one, also while it is locked', root, true],
    ['stay when the same words have a new password', another, true],
    ['stay when the fingerprint of the stored wallet is not known yet', notKnownYet, true],
    ['stay when its state has no list of wallets', { ...root, wallets: 'text' }, true],
  ])('the payments nobody knows the outcome of %s', async (_label, stored, isKept) => {
    const browser = start(stored, payments);
    await removeLeftOver();
    expect(browser.session.all()).toEqual(isKept ? payments : {});
  });

  it('payments that name no account stay while a wallet is stored', async () => {
    const unnamed = { [OWN_SENDS_KEY]: { walletId: WALLET_ID, sends: ['a payment'] } };
    const browser = start(otherWords, unnamed);
    await removeLeftOver();
    expect(browser.session.all()).toEqual(unnamed);
  });

  it('the transactions a wallet sent go too with a session nobody can list', async () => {
    const notes = { 'cat21:spent-coins': 'notes' };
    const sent = { [SENT_TRANSACTIONS_KEY]: { walletId: WALLET_ID, sent: ['a transaction'] } };
    const browser = start(root, { ...unlock, ...sent, ...notes });
    browser.session.before.set('get', () => Promise.reject(new Error('IO error')));
    await clearChromeStorage(WALLET_ID);
    browser.session.before.delete('get');
    expect(browser.session.all()).toEqual(notes);
  });

  it('the transactions a wallet sent go in one step with it, the notes of spent coins stay', async () => {
    const notes = { 'cat21:spent-coins': 'notes' };
    const sent = { [SENT_TRANSACTIONS_KEY]: { walletId: WALLET_ID, sent: ['a transaction'] } };
    const browser = start(root, { ...unlock, ...notes, ...sent });
    await clearChromeStorage(WALLET_ID);
    expect(browser.session.all()).toEqual(notes);
  });

  it('the signed transaction to send again goes in one step with the wallet', async () => {
    const browser = start(root, { ...unlock, ...again });
    await clearChromeStorage(WALLET_ID);
    expect(browser.session.all()).toEqual({});
  });

  it('it goes with a session nobody can list', async () => {
    const browser = start(root, { ...unlock, ...again });
    browser.session.before.set('get', () => Promise.reject(new Error('IO error')));
    await clearChromeStorage(WALLET_ID);
    browser.session.before.delete('get');
    expect(browser.session.all()).toEqual({});
  });

  it.each([
    ['stays while the wallet is in its unlock', WALLET_ID, true],
    ['goes at the start of a window when the unlock is of another wallet', OTHER_ID, false],
  ])('the signed transaction to send again %s', async (_label, walletId, isKept) => {
    const session = { ...unlock, walletUnlockId: `${walletId}:this unlock`, ...again };
    const browser = start(root, session);
    await removeLeftOver();
    expect(browser.session.all()).toEqual(isKept ? session : {});
  });

  it.each([
    ['go at the start of a window when they are of another wallet', OTHER_ID, false],
    ['stay when they are of the stored one', WALLET_ID, true],
  ])('the transactions a wallet sent %s', async (_label, walletId, isKept) => {
    const sent = { [SENT_TRANSACTIONS_KEY]: { walletId, sent: ['a transaction'] } };
    const browser = start(root, sent);
    await removeLeftOver();
    expect(browser.session.all()).toEqual(isKept ? sent : {});
  });

  it.each([
    ['never answers', 0, 0],
    ['answers once and never again', 1, READ_LIMIT_MS],
  ])('%s: another window still gets its turn', async (_label, answers, waitMs) => {
    const session = { ...unlock, 'form-state-1': { walletId: OTHER_ID } };
    const browser = start(root, session);
    let asked = 0;
    browser.session.before.set('get', () => {
      asked += 1;
      return asked > answers ? new Promise<void>(() => undefined) : undefined;
    });
    vi.useFakeTimers();
    const removal = removeLeftOver();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toBe(answers + 1);
    let turns = 0;
    const turn = whileWalletIs(WALLET_ID, () => Promise.resolve((turns += 1)));
    turn.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(waitMs);
    expect(turns).toBe(1);
    await turn;
    // It ends on its own, and what nobody could look at stays.
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await removal;
    expect(browser.session.all()).toEqual(session);
  });
});
