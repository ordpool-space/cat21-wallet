/**
 * @test-kind integration
 * Real:   the store of each window with redux-persist and its write of the state, the monitor
 *         that notifies, the account the service worker reads
 * Faked:  chrome.storage and the lock manager, one of each for all windows; the socket of the
 *         bitcoin API and the price
 * Proves: a window that stores its state keeps what another window changed since
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { loadPasswordWorker } from '@tests/unit/password-worker';
import { storedLedgerRoot, storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountId } from '@leather.io/models';

vi.mock('@leather.io/services', () => ({
  fetchOrdpoolPrices: () => Promise.resolve({ USD: 50_000 }),
}));

const ROOT = 'persist:root';
const fingerprint = 'aabbccdd';
const settings = {
  userSelectedTheme: 'system',
  dismissedMessages: [],
  dismissedPromoIndexes: [],
  discardedInscriptions: [],
  isNotificationsEnabled: true,
};

let browser: ReturnType<typeof browserStorage>;
const opened: { pause(): void }[] = [];

function start(root: object) {
  browser = browserStorage({ local: { [ROOT]: root } });
  vi.stubGlobal('chrome', {
    ...chrome,
    storage: browser.chromeStorage,
    runtime: { sendMessage: () => Promise.resolve(), getURL: (path: string) => path },
  });
}

/** A wallet with one account, stored in the layout of today. */
function walletRoot() {
  return {
    ...storedRoot({ highestAccountIndex: 0 }),
    settings,
    keychains: { ids: [], entities: {} },
    _persist: { version: 3, rehydrated: true },
  };
}

function stored() {
  const { [ROOT]: root } = browser.local.all();
  return Object(root);
}
function storedAccounts() {
  return stored().chains.stx[fingerprint].highestAccountIndex + 1;
}

async function openWindow() {
  // Resets the modules, so each window has its own. The actions of the accounts load the worker.
  await loadPasswordWorker();
  const { persistor, store } = await import('@app/store');
  const { settingsSlice } = await import('./settings/settings.slice');
  const { stxChainSlice } = await import('./chains/stx-chain.slice');
  const { userSwitchesAccount } = await import('./active/active.slice');
  const { selectWalletAccountRefTree } = await import('./common/wallet-type.selectors');
  const { userChoosesAccount } = await import('./active/active.actions');
  const { takeBackNewAccount } = await import('./chains/stx-chain.actions');
  const wallet = await import('@shared/storage/wallet-of-window');
  const { userAddsKeychains } = await import('@leather.io/state');
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  // What a window stores when it starts.
  await persistor.flush();
  opened.push(persistor);
  const { actions } = settingsSlice;

  /** Changes the state without waiting for its write. */
  const change = {
    theme: (theme: 'dark' | 'light') => store.dispatch(actions.setUserSelectedTheme(theme)),
    hiddenAmounts: () => store.dispatch(actions.togglePrivateMode()),
    notifications: () => store.dispatch(actions.toggleNotificationsEnabled()),
    message: (id: string) => store.dispatch(actions.messageDismissed(id)),
    account: (accountIndex: number, of = fingerprint) =>
      store.dispatch(userSwitchesAccount({ fingerprint: of, accountIndex })),
    /** As a person does in the list of accounts, with the object the list has. */
    choice: (account: AccountId) => store.dispatch(userChoosesAccount(account)),
    /** As after an account that was not stored. */
    takeBack: (before: ReturnType<typeof store.getState>) =>
      store.dispatch(takeBackNewAccount(before)),
    /** As "Create new account" does, which also makes it the active one. */
    addAccount() {
      store.dispatch(stxChainSlice.actions.createNewAccount({ fingerprint, descriptor: '' }));
      const { highestAccountIndex } = store.getState().chains.stx[fingerprint];
      store.dispatch(userSwitchesAccount({ fingerprint, accountIndex: highestAccountIndex }));
    },
    addLedgerAccount(accountIndex: number) {
      const descriptor = `[${fingerprint}/84'/0'/${accountIndex}']xpub-of-${accountIndex}`;
      store.dispatch(userAddsKeychains({ accountKeychains: [{ chain: 'bitcoin', descriptor }] }));
    },
  };
  type Change = typeof change;
  return {
    change,
    wallet,
    state: () => store.getState(),
    flush: () => persistor.flush(),
    async store<Name extends keyof Change>(name: Name, ...args: Parameters<Change[Name]>) {
      Reflect.apply(change[name], undefined, args);
      await persistor.flush();
    },
    accounts: (): AccountId[] =>
      selectWalletAccountRefTree(store.getState()).flatMap(each => each.accounts),
  };
}

/** The next write lands, and is told as failed. */
function landWithError() {
  browser.local.before.set('set', async () => {
    browser.local.before.delete('set');
    await browser.local.put(browser.local.writes.at(-1) ?? {});
    throw new Error('no answer in time');
  });
}
function failNextWrite() {
  browser.local.before.set('set', () => {
    browser.local.before.delete('set');
    return Promise.reject(new Error('QUOTA_BYTES'));
  });
}

/** What the notification of a payment says, once the service worker is told of one. */
async function notificationOfPayment() {
  const sockets: { onmessage?(event: { data: string }): void }[] = [];
  const create = vi.fn();
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        sockets.push(this);
      }
    }
  );
  Object.assign(chrome, { notifications: { create } });
  const { createBitcoinTransactionMonitor } = await import(
    '@background/monitors/address-monitors/bitcoin-transaction-monitor'
  );
  createBitcoinTransactionMonitor([
    {
      chain: 'bitcoin',
      accountIndex: 0,
      isCurrent: true,
      address: 'bc1qown',
      bitcoinUrl: 'https://api.ordpool.space/api',
    },
  ]);
  const transaction = {
    txid: 'a1'.repeat(32),
    vin: [{ prevout: { scriptpubkey_address: 'bc1qother' } }],
    vout: [{ scriptpubkey_address: 'bc1qown', value: 50_000 }],
    fee: 200,
    status: { confirmed: true, block_height: 900_000 },
  };
  const changes = { bc1qown: { mempool: [], confirmed: [transaction], removed: [] } };
  sockets[0]?.onmessage?.({ data: JSON.stringify({ 'multi-address-transactions': changes }) });
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  return create.mock.lastCall?.[0].message;
}

/** The account an agent and the daily limits count for. */
async function accountOfWorker() {
  const { storedAccount } = await import('@background/cat21/decode-agent-policy');
  return storedAccount(stored())?.expected.accountId;
}

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  start(walletRoot());
});
afterEach(() => {
  opened.splice(0).forEach(page => page.pause());
  vi.unstubAllGlobals();
});

describe('a setting changed in another window', { timeout: 60_000 }, () => {
  it('hidden amounts stay hidden, and a notification names none', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('hiddenAmounts');
    await older.store('theme', 'dark');
    expect(stored().settings).toEqual({
      ...settings,
      isPrivateMode: true,
      userSelectedTheme: 'dark',
    });
    expect(await notificationOfPayment()).toBe('Account 1 received bitcoin');
  });

  it('amounts shown again stay shown', async () => {
    start({ ...walletRoot(), settings: { ...settings, isPrivateMode: true } });
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('hiddenAmounts');
    await older.store('theme', 'dark');
    expect(stored().settings).toMatchObject({ isPrivateMode: false, userSelectedTheme: 'dark' });
    expect(await notificationOfPayment()).toBe('Account 1 received 50\u00a0000\u00a0sats ($25.00)');
  });

  it('stays through every later write of a window that does not know it', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('hiddenAmounts');
    await older.store('theme', 'dark');
    await older.store('message', 'a message');
    await older.store('theme', 'light');
    expect(stored().settings).toEqual({
      ...settings,
      isPrivateMode: true,
      userSelectedTheme: 'light',
      dismissedMessages: ['a message'],
    });
  });

  it('notifications that were turned off stay off, beside hidden amounts', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('notifications');
    await newer.store('hiddenAmounts');
    await older.store('theme', 'dark');
    expect(stored().settings).toMatchObject({
      isNotificationsEnabled: false,
      isPrivateMode: true,
      userSelectedTheme: 'dark',
    });
  });

  it('that the stored state never had counts too, not the default of the older window', async () => {
    const { isNotificationsEnabled: _, ...without } = settings;
    start({ ...walletRoot(), settings: without });
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('notifications');
    await older.store('theme', 'dark');
    expect(stored().settings).toMatchObject({
      isNotificationsEnabled: true,
      userSelectedTheme: 'dark',
    });
  });

  it('counts too when the older window could not store its state as it started', async () => {
    const { isNotificationsEnabled: _, ...without } = settings;
    start({ ...walletRoot(), settings: without });
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    const older = await openWindow();
    browser.local.before.delete('set');
    expect(stored().settings).toEqual(without);
    await (await openWindow()).store('notifications');
    await older.store('theme', 'dark');
    expect(stored().settings).toMatchObject({
      isNotificationsEnabled: true,
      userSelectedTheme: 'dark',
    });
  });

  it('changed in both, the later one counts', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('theme', 'light');
    await older.store('theme', 'dark');
    expect(stored().settings.userSelectedTheme).toBe('dark');
  });
});

describe('a change that is not stored yet', { timeout: 60_000 }, () => {
  it('goes with the next write after one that failed', async () => {
    const [page, other] = [await openWindow(), await openWindow()];
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    await page.store('hiddenAmounts');
    browser.local.before.delete('set');
    expect(stored().settings.isPrivateMode).toBeUndefined();
    await other.store('notifications');
    await page.store('theme', 'dark');
    expect(stored().settings).toMatchObject({
      isPrivateMode: true,
      isNotificationsEnabled: false,
      userSelectedTheme: 'dark',
    });
  });

  it('goes with the next write after one that was held back', async () => {
    const [page, other] = [await openWindow(), await openWindow()];
    const answer = Promise.withResolvers<void>();
    const removing = page.wallet.removeOwnWallet(() => answer.promise);
    await page.store('hiddenAmounts');
    expect(stored().settings.isPrivateMode).toBeUndefined();
    await other.store('notifications');
    answer.reject(new Error('the wallet was not removed'));
    await expect(removing).rejects.toThrow('the wallet was not removed');
    await page.store('theme', 'dark');
    expect(stored().settings).toMatchObject({
      isPrivateMode: true,
      isNotificationsEnabled: false,
      userSelectedTheme: 'dark',
    });
  });
});

describe('a write that landed and was told as failed', { timeout: 60_000 }, () => {
  const shown = { ...settings, isPrivateMode: false };

  it('is taken back by the next one', async () => {
    start({ ...walletRoot(), settings: shown });
    const page = await openWindow();
    landWithError();
    await page.store('hiddenAmounts');
    expect(stored().settings.isPrivateMode).toBe(true);
    await page.store('hiddenAmounts');
    expect(stored().settings).toEqual(shown);
  });

  it('is taken back also when the next one failed too, with a change of something else', async () => {
    start({ ...walletRoot(), settings: shown });
    const page = await openWindow();
    landWithError();
    await page.store('hiddenAmounts');
    failNextWrite();
    await page.store('hiddenAmounts');
    expect(stored().settings.isPrivateMode).toBe(true);
    await page.store('theme', 'dark');
    expect(stored().settings).toEqual({ ...shown, userSelectedTheme: 'dark' });
  });

  it('leaves no new account active that the window took back', async () => {
    const page = await openWindow();
    const before = page.state();
    landWithError();
    await page.store('addAccount');
    expect(await accountOfWorker()).toBe(`${fingerprint}:1`);
    await page.store('takeBack', before);
    expect(await accountOfWorker()).toBe(`${fingerprint}:0`);
    // The number of accounts never gets smaller, so the empty one stays in the list.
    expect(storedAccounts()).toBe(2);
  });

  it('counts no more once a write succeeded', async () => {
    start({ ...walletRoot(), settings: shown });
    const [page, other] = [await openWindow(), await openWindow()];
    landWithError();
    await page.store('hiddenAmounts');
    await page.store('hiddenAmounts');
    await other.store('hiddenAmounts');
    await page.store('theme', 'dark');
    expect(stored().settings).toMatchObject({ isPrivateMode: true, userSelectedTheme: 'dark' });
  });
});

describe('an account a person chooses in an older window', { timeout: 60_000 }, () => {
  const first = { fingerprint, accountIndex: 0 };

  it('is the active one, though the window showed it already', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('addAccount');
    expect(await accountOfWorker()).toBe(`${fingerprint}:1`);
    await older.store('choice', first);
    expect(await accountOfWorker()).toBe(`${fingerprint}:0`);
    // The choice is stored, and counts no more against a later one elsewhere.
    await newer.store('choice', { fingerprint, accountIndex: 1 });
    await older.store('theme', 'dark');
    expect(await accountOfWorker()).toBe(`${fingerprint}:1`);
    // The same object again, as the list of accounts gives it.
    await older.store('choice', first);
    expect(await accountOfWorker()).toBe(`${fingerprint}:0`);
  });

  it('stays chosen while a write that began before ends', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('addAccount');
    const gate = Promise.withResolvers<void>();
    const isWriting = vi.fn(() => gate.promise);
    browser.local.before.set('set', isWriting);
    const theme = older.store('theme', 'dark');
    await vi.waitFor(() => expect(isWriting).toHaveBeenCalledTimes(1));
    const choice = older.store('choice', first);
    gate.resolve();
    await Promise.all([theme, choice]);
    expect(isWriting).toHaveBeenCalledTimes(2);
    expect(stored().settings.userSelectedTheme).toBe('dark');
    expect(await accountOfWorker()).toBe(`${fingerprint}:0`);
  });

  it('stays chosen after a write that failed', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('addAccount');
    failNextWrite();
    await older.store('choice', first);
    expect(await accountOfWorker()).toBe(`${fingerprint}:1`);
    await older.store('theme', 'dark');
    expect(await accountOfWorker()).toBe(`${fingerprint}:0`);
  });

  it('is no choice when the window only follows another one', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('addAccount');
    await older.store('account', 0);
    expect(await accountOfWorker()).toBe(`${fingerprint}:1`);
  });
});

describe('an account made or chosen in another window', { timeout: 60_000 }, () => {
  it('stays in the list through every write of a window that does not know it', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('addAccount');
    await older.store('theme', 'dark');
    expect(storedAccounts()).toBe(2);
    await older.store('hiddenAmounts');
    expect(storedAccounts()).toBe(2);
    expect((await openWindow()).accounts()).toHaveLength(2);
  });

  it('two of them stay when the older window makes one', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('addAccount');
    await newer.store('addAccount');
    await older.store('addAccount');
    expect(storedAccounts()).toBe(3);
    await older.store('theme', 'dark');
    expect(storedAccounts()).toBe(3);
  });

  it('made in both windows, it is one more: the same one', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('addAccount');
    await older.store('addAccount');
    expect(storedAccounts()).toBe(2);
  });

  it('the active one stays active, for the service worker too', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('addAccount');
    await older.store('theme', 'dark');
    expect(stored().active).toEqual({ account: { fingerprint, accountIndex: 1 } });
    expect(await accountOfWorker()).toBe(`${fingerprint}:1`);
  });

  it('no account of a Ledger is listed without its keys', async () => {
    const id = `${fingerprint}/84'/0'/0'`;
    const first = { chain: 'bitcoin', descriptor: `[${id}]xpub-of-0` };
    const ledger = {
      ...storedLedgerRoot(),
      settings,
      keychains: { ids: [id], entities: { [id]: first } },
      _persist: { version: 3, rehydrated: true },
    };
    start(ledger);
    const [older, newer] = [await openWindow(), await openWindow()];
    await newer.store('addLedgerAccount', 1);
    const { wallets, keychains } = stored();
    expect(keychains.ids).toHaveLength(2);
    await older.store('theme', 'dark');
    expect(stored()).toMatchObject({ wallets, keychains });
    // Both add keys: those of the window that stores last count, and the list is theirs.
    await older.store('addLedgerAccount', 2);
    const { ids, entities } = stored().keychains;
    expect(Object.keys(entities).sort()).toEqual([...ids].sort());
    expect((await openWindow()).accounts()).toHaveLength(2);
  });
});

describe('the write of a window', { timeout: 60_000 }, () => {
  it('leaves everything as it is stored when the window changed nothing', async () => {
    const page = await openWindow();
    await page.store('hiddenAmounts');
    await page.store('addAccount');
    const before = browser.local.all();
    browser.local.writes.length = 0;
    // A window stores its state once when it starts.
    await openWindow();
    expect(browser.local.writes).toHaveLength(1);
    expect(browser.local.all()).toEqual(before);
  });

  it('adds a slice that is not stored', async () => {
    const { networks, ...without } = walletRoot();
    start(without);
    const page = await openWindow();
    expect(page.state().networks).toEqual(networks);
    expect(stored()).toMatchObject({ networks });
  });

  it('stores a state it migrated whole, although nobody changed anything', async () => {
    const { keychains: _, wallets: __, ...rest } = walletRoot();
    const { [fingerprint]: key } = rest.softwareKeys.entities;
    start({
      ...rest,
      chains: { stx: { default: { highestAccountIndex: 1, currentAccountStacksDescriptor: '' } } },
      softwareKeys: {
        ids: ['default'],
        entities: { default: { ...key, id: 'default', salt: rest.softwareKeys.salt } },
      },
      _persist: { version: 2, rehydrated: true },
    });
    const page = await openWindow();
    const { inMemoryKeys: _keys, ui: _ui, ...state } = page.state();
    expect(stored()).toEqual(state);
    expect(stored()._persist.version).toBe(3);
  });
});
