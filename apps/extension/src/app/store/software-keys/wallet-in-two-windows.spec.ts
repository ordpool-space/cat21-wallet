/**
 * @test-kind integration
 * Real:   the store of each window with redux-persist, the encryption of the Secret Key, the
 *         making, restoring and unlocking of a wallet, the service worker's removal
 * Faked:  chrome.storage and the lock manager, one of each for all windows; the search for
 *         accounts with transactions; the web worker that stretches the password, with one hash
 * Proves: a window writes only the wallet it was opened with, over the whole storage
 */
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex } from '@noble/hashes/utils';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { freshLimits } from '@tests/unit/fresh-limits';
import { limitsOf } from '@tests/unit/limits-port';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import z from 'zod';

import { CONNECTED_SITES_KEY } from '@shared/connected-sites';
import { AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY } from '@shared/storage/agent-limits-keys';

vi.mock('@shared/crypto/generate-encryption-key', () => ({
  // 48 bytes, as the real one gives.
  deriveEncryptionKey: ({ password, salt }: { password: string; salt: string }) =>
    Promise.resolve(bytesToHex(sha512(`${salt} ${password}`).slice(0, 48))),
}));
/** The last account the search for transactions finds. */
const search = vi.hoisted(() => ({ result: () => Promise.resolve(0) }));
vi.mock('@app/common/account-restoration/account-restore', () => ({
  recurseAccountsForActivity: () => search.result(),
}));

const ROOT = 'persist:root';
const FIRST =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const SECOND = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const FIRST_FINGERPRINT = '73c5da0a';

let browser: ReturnType<typeof browserStorage>;
/** The wallet that was stored each time the service worker ended the use of one. */
const endedWhile: (string | null)[] = [];
const toSite = vi.fn<typeof chrome.tabs.sendMessage>(() => Promise.resolve());

async function openWorker() {
  vi.resetModules();
  const { endWalletUse, forgetWithWallet, removeDamagedWallet, removeWallet } = await import(
    '@background/messaging/internal-methods/end-wallet'
  );
  const { walletIdOf } = await import('@shared/storage/wallet-of-window');
  // In place of `background.ts`, which ends the sessions at the orderbook here.
  forgetWithWallet(() => void endedWhile.push(walletIdOf(browser.local.all()[ROOT])));
  return (message: { method: string; payload?: { walletId: string | null } }) => {
    if (message.method === 'RemoveDamagedWallet') return removeDamagedWallet();
    if (message.method === 'RemoveWallet') return removeWallet(message.payload?.walletId ?? null);
    if (message.method === 'EndWalletUse') return endWalletUse(message.payload?.walletId ?? null);
    return Promise.resolve();
  };
}

async function openWindow() {
  vi.resetModules();
  const { persistor, store } = await import('@app/store');
  const { keyActions } = await import('./software-key.actions');
  const { inMemoryKeyActions } = await import('../in-memory-key/in-memory-key.actions');
  const { createNewAccount } = await import('../chains/stx-chain.actions');
  const { settingsSlice } = await import('../settings/settings.slice');
  const restoring = await import('@app/common/phrase-to-restore');
  const { keepMade } = await import('@app/common/backed-up-key');
  const wallet = await import('@shared/storage/wallet-of-window');
  const { askToRemoveWallet } = await import('@app/common/ask-worker');
  const { resetWallet } = await import('@leather.io/state');
  const { decodeText } = await import('@shared/utils/text-encoding');
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));

  async function setPassword(password: string) {
    const { bitcoinClient, bnsV2Client, stacksClient } = await import('@leather.io/query');
    const restored = restoring.phraseToRestore();
    const [made = ''] = Object.values(store.getState().inMemoryKeys.keys);
    await store.dispatch(
      keyActions.setWalletEncryptionPassword({
        password,
        restored,
        shown: { secretKey: restored?.secretKey ?? decodeText(made), isShown: () => true },
        btcClient: bitcoinClient({ networkName: 'mainnet', basePath: 'http://localhost' }),
        bnsV2Client: bnsV2Client(),
        stxClient: stacksClient('http://localhost'),
      })
    );
  }
  return {
    store,
    wallet,
    setPassword,
    enter(phrase: string) {
      keepMade(phrase);
      store.dispatch(inMemoryKeyActions.generateWalletKey(phrase));
    },
    restore: (secretKey: string, isSameWallet: boolean) =>
      restoring.keepPhraseToRestore({
        secretKey,
        isSameWallet,
        replacedId: wallet.ownWalletId() ?? '',
      }),
    unlock: (password: string) => store.dispatch(keyActions.unlockWalletAction(password)),
    lockHere: () => store.dispatch(inMemoryKeyActions.lockWallet()),
    keysInMemory: () => Object.keys(store.getState().inMemoryKeys.keys),
    /** Any change of the state has redux-persist store all of it. */
    async clickTheme(theme: 'dark' | 'light') {
      store.dispatch(settingsSlice.actions.setUserSelectedTheme(theme));
      await persistor.flush();
    },
    lastAccount: (fingerprint = FIRST_FINGERPRINT) =>
      store.getState().chains.stx[fingerprint]?.highestAccountIndex,
    addAccount: () => store.dispatch(createNewAccount(FIRST_FINGERPRINT)),
    async remove() {
      await wallet.removeOwnWallet(askToRemoveWallet);
      store.dispatch(resetWallet());
      await persistor.flush();
    },
    flush: () => persistor.flush(),
  };
}
type Page = Awaited<ReturnType<typeof openWindow>>;

const LIMITS_OF = `${FIRST_FINGERPRINT}:0`;
/** The first limits of the account, stored as the service worker stores them. */
async function saveLimits(limits: AgentPolicy) {
  expect(await limitsOf(browser).save(LIMITS_OF, limits, 'none')).toEqual({ outcome: 'stored' });
}
/** The limits of every account, as they count for an agent. */
async function limitsNow() {
  return (await limitsOf(browser).read()).accounts;
}

function storedName({ wallet }: Page) {
  return wallet.walletIdOf(browser.local.all()[ROOT]);
}

async function make(page: Page, phrase: string, password: string) {
  page.enter(phrase);
  await page.setPassword(password);
  await page.flush();
}

beforeEach(async () => {
  endedWhile.length = 0;
  toSite.mockClear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  localStorage.clear();
  browser = browserStorage();
  vi.stubGlobal('chrome', {
    ...chrome,
    storage: browser.chromeStorage,
    tabs: { query: () => Promise.resolve([]), sendMessage: toSite },
    windows: { getAll: () => Promise.resolve([]) },
    runtime: { sendMessage: () => Promise.resolve() },
  });
  const worker = await openWorker();
  Object.assign(chrome.runtime, { sendMessage: worker });
});
afterEach(() => {
  search.result = () => Promise.resolve(0);
  vi.unstubAllGlobals();
});

const after: [string, (page: Page) => Promise<void>][] = [
  ['removed the wallet', page => page.remove()],
  [
    'removed it and made another',
    async page => {
      await page.remove();
      await make(page, SECOND, 'second password');
    },
  ],
  [
    'removed it and restored the same',
    async page => {
      await page.remove();
      await make(page, FIRST, 'second password');
    },
  ],
];

describe('an older window', { timeout: 60_000 }, () => {
  it.each(after)('changes nothing in the whole storage once another one %s', async (_, change) => {
    await make(await openWindow(), FIRST, 'first password');
    const [older, newer] = [await openWindow(), await openWindow()];
    await change(newer);
    const before = { local: browser.local.all(), session: browser.session.all() };
    await older.clickTheme('dark');
    await expect(older.unlock('first password')).rejects.toMatchObject({ refusal: 'changed' });
    older.enter(SECOND);
    await expect(older.setPassword('third password')).rejects.toMatchObject({ refusal: 'changed' });
    await expect(older.remove()).rejects.toMatchObject({ refusal: 'changed' });
    expect({ local: browser.local.all(), session: browser.session.all() }).toEqual(before);

    await newer.clickTheme('dark');
    expect(browser.local.all()[ROOT]).toMatchObject({ settings: { userSelectedTheme: 'dark' } });
  });

  it('that was opened before there was a wallet leaves the one another made', async () => {
    const [older, newer] = [await openWindow(), await openWindow()];
    older.enter(SECOND);
    await make(newer, FIRST, 'first password');
    const before = { local: browser.local.all(), session: browser.session.all() };
    await older.clickTheme('dark');
    await expect(older.setPassword('third password')).rejects.toMatchObject({ refusal: 'changed' });
    expect({ local: browser.local.all(), session: browser.session.all() }).toEqual(before);
    expect(older.store.getState().softwareKeys.ids).toEqual([]);
  });
});

const policy: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 50_000,
  dailyCapSats: 100_000,
  maxFeeRateSatPerVbyte: 100,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};

describe('a stored wallet', { timeout: 60_000 }, () => {
  it('that was removed leaves no limits for the same one made again', async () => {
    const page = await openWindow();
    await make(page, FIRST, 'first password');
    await saveLimits(policy);
    await page.remove();
    await make(page, FIRST, 'second password');
    await openWindow();
    expect(await limitsNow()).toEqual({});
    expect(Object(browser.local.all()[ROOT]).agentPolicy).toEqual({
      policies: {},
      spentToday: {},
    });
  });

  it('that is made begins its limits anew in the step that stores it', async () => {
    const page = await openWindow();
    const left = { accounts: { [`${FIRST_FINGERPRINT}:0`]: policy }, toCheck: [], of: 'left' };
    await chrome.storage.local.set({ [AGENT_LIMITS_KEY]: left, [AGENT_LIMITS_MOVED_KEY]: 'left' });
    await make(page, FIRST, 'first password');
    const wallets = browser.local.writes.filter(items => page.wallet.holdsWallet(items[ROOT]));
    expect(wallets[0]).toEqual({ ...freshLimits, [ROOT]: expect.any(Object) });
    expect(browser.local.all()[AGENT_LIMITS_MOVED_KEY]).not.toBe('left');
  });

  it('that is opened keeps its bytes and its password', async () => {
    await make(await openWindow(), FIRST, 'first password');
    const { [ROOT]: root } = browser.local.all();
    browser = browserStorage({ local: { [ROOT]: root } });
    Object.assign(chrome, { storage: browser.chromeStorage });
    const page = await openWindow();
    await page.flush();
    const { softwareKeys } = page.store.getState();
    expect(JSON.stringify(browser.local.all()[ROOT])).toBe(JSON.stringify(root));
    expect(root).toMatchObject({ softwareKeys });
    await page.unlock('first password');
    expect(page.keysInMemory()).toEqual([FIRST_FINGERPRINT]);
  });

  it.each([
    ['no salt', undefined],
    ['nothing as its salt', null],
    ['an empty salt', ''],
  ])('with %s opens with its password each time, and is no damaged one', async (_, salt) => {
    await make(await openWindow(), FIRST, 'first password');
    const { encryptMnemonic } = await import('@stacks/encryption');
    const key = {
      type: 'software',
      id: FIRST_FINGERPRINT,
      encryptedSecretKey: bytesToHex(await encryptMnemonic(FIRST, 'first password')),
    };
    const { salt: _salt, ...keys } = z
      .object({ softwareKeys: z.object({ ids: z.array(z.string()) }).passthrough() })
      .parse(Object(browser.local.all()[ROOT])).softwareKeys;
    const softwareKeys = {
      ...keys,
      entities: { [FIRST_FINGERPRINT]: key },
      ...(salt === undefined ? {} : { salt }),
    };
    const root = { ...Object(browser.local.all()[ROOT]), softwareKeys };
    browser = browserStorage({ local: { [ROOT]: root } });
    Object.assign(chrome, { storage: browser.chromeStorage });
    const [page, other] = [await openWindow(), await openWindow()];
    const name = page.wallet.ownWalletId();
    expect(name).toEqual(expect.any(String));
    for (const each of [page, other]) {
      await expect(each.unlock('another password')).rejects.toThrow();
      await each.unlock('first password');
      expect(each.keysInMemory()).toEqual([FIRST_FINGERPRINT]);
      await each.clickTheme('dark');
    }
    // The unlock stores nothing beside its session: the key and the name stay.
    expect(browser.local.all()[ROOT]).toMatchObject({
      softwareKeys,
      settings: { userSelectedTheme: 'dark' },
    });
    expect([storedName(page), page.wallet.oldWindow(), other.wallet.oldWindow()]).toEqual([
      name,
      null,
      null,
    ]);
    const answer = await chrome.runtime.sendMessage({ method: 'RemoveDamagedWallet' });
    expect(answer).toEqual({ result: 'refused', refusal: 'changed' });
    const next = await openWindow();
    await next.unlock('first password');
    expect(next.keysInMemory()).toEqual([FIRST_FINGERPRINT]);
  });

  it('is removed with its session, and only the settings are stored after', async () => {
    const page = await openWindow();
    await make(page, FIRST, 'first password');
    expect(browser.session.all()).toHaveProperty('encryptionKey');
    await page.remove();
    expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: expect.any(Object) });
    expect(page.wallet.holdsWallet(browser.local.all()[ROOT])).toBe(false);
    expect(browser.session.all()).toEqual({});
  });

  it('is not made while its use cannot be stored: nothing is shown or unlocked', async () => {
    const page = await openWindow();
    page.enter(FIRST);
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    await expect(page.setPassword('first password')).rejects.toMatchObject({ refusal: 'silent' });
    browser.local.before.delete('set');
    expect(page.store.getState().softwareKeys.ids).toEqual([]);
    expect(browser.session.all()).toEqual({});
    await page.setPassword('first password');
    expect(page.store.getState().softwareKeys.ids).toEqual([FIRST_FINGERPRINT]);
  });
});

describe('a wallet restored in place of the stored one', { timeout: 60_000 }, () => {
  async function lockedWithPolicy() {
    const first = await openWindow();
    await make(first, FIRST, 'first password');
    await saveLimits(policy);
    await chrome.storage.local.set({ logs: ['a line'], 'cat21:spend-ledger': { sats: 9 } });
    localStorage.setItem('cat21-session-bc1p', 'a login');
    return openWindow();
  }

  it('changes nothing before the password is set', async () => {
    const page = await lockedWithPolicy();
    const before = browser.local.all();
    page.restore(SECOND, false);
    await page.flush();
    expect(browser.local.all()).toEqual(before);
    const next = await openWindow();
    await next.unlock('first password');
    expect(next.keysInMemory()).toEqual([FIRST_FINGERPRINT]);
  });

  it('keeps the limits when it is the same one', async () => {
    const page = await lockedWithPolicy();
    const before = page.wallet.ownWalletId();
    page.restore(FIRST, true);
    await page.setPassword('new password');
    await page.flush();
    expect(page.wallet.ownWalletId()).not.toBe(before);
    expect(await limitsNow()).toEqual({ [LIMITS_OF]: policy });
    const next = await openWindow();
    await expect(next.unlock('first password')).rejects.toThrow();
    await next.unlock('new password');
    expect(next.keysInMemory()).toEqual([FIRST_FINGERPRINT]);
  });

  it('leaves the stored limits as they are when it is the same one', async () => {
    const page = await lockedWithPolicy();
    const stored = { accounts: { [`${FIRST_FINGERPRINT}:0`]: policy }, toCheck: [], of: 'its own' };
    const limits = { [AGENT_LIMITS_KEY]: stored, [AGENT_LIMITS_MOVED_KEY]: 'its own' };
    await chrome.storage.local.set(limits);
    page.restore(FIRST, true);
    await page.setPassword('new password');
    await page.flush();
    expect(browser.local.all()).toMatchObject(limits);
  });

  /** Three accounts, two of them made in another window that `page` has not heard of. */
  async function withThreeAccounts() {
    const first = await openWindow();
    await make(first, FIRST, 'first password');
    const page = await openWindow();
    // A window stores its whole state once when it starts, also over accounts that another one
    // makes meanwhile. The accounts here are made after that write.
    await page.flush();
    await first.addAccount();
    await first.addAccount();
    await first.flush();
    expect(first.lastAccount()).toBe(2);
    expect(page.lastAccount()).toBe(0);
    expect(storedLastAccount()).toBe(2);
    return page;
  }
  function storedLastAccount(fingerprint = FIRST_FINGERPRINT) {
    const { [ROOT]: root } = browser.local.all();
    return z
      .object({
        chains: z.object({
          stx: z.record(z.string(), z.object({ highestAccountIndex: z.number() })),
        }),
      })
      .parse(root).chains.stx[fingerprint].highestAccountIndex;
  }

  it.each<[string, () => Promise<number>, number]>([
    ['finds no transaction', () => Promise.resolve(0), 2],
    ['finds one of an account before the last', () => Promise.resolve(1), 2],
    ['finds one of a later account', () => Promise.resolve(5), 5],
    ['fails', () => Promise.reject(new Error('no network')), 2],
    ['has no answer', () => new Promise<number>(() => undefined), 2],
  ])('has the accounts of the same one when the search %s', async (_, result, last) => {
    const page = await withThreeAccounts();
    let isAsked = false;
    search.result = () => {
      isAsked = true;
      return result();
    };
    page.restore(FIRST, true);
    await page.setPassword('new password');
    // Whole from the first write on, before the search has ended.
    expect(storedLastAccount()).toBeGreaterThanOrEqual(2);
    await vi.waitFor(() => expect(page.lastAccount()).toBe(last));
    await page.flush();
    expect(isAsked).toBe(true);
    expect([page.lastAccount(), storedLastAccount()]).toEqual([last, last]);
    expect((await openWindow()).lastAccount()).toBe(last);
  });

  it.each([0, 1, 5])('has of another one the accounts the search finds, up to %i', async last => {
    const page = await withThreeAccounts();
    search.result = () => Promise.resolve(last);
    page.restore(SECOND, false);
    await page.setPassword('new password');
    const [fingerprint] = page.store.getState().softwareKeys.ids;
    await vi.waitFor(() => expect(page.lastAccount(fingerprint)).toBe(last));
    await page.flush();
    expect(storedLastAccount(fingerprint)).toBe(last);
    expect(page.lastAccount()).toBeUndefined();
  });

  it('starts with nothing of the other one', async () => {
    const page = await lockedWithPolicy();
    page.restore(SECOND, false);
    await page.setPassword('new password');
    await page.flush();
    const { [ROOT]: root, ...rest } = browser.local.all();
    expect(rest).toEqual({ ...freshLimits, 'cat21:spend-ledger': { sats: 9 } });
    expect(await limitsNow()).toEqual({});
    expect(JSON.stringify(root)).not.toContain(FIRST_FINGERPRINT);
    expect(localStorage.getItem('cat21-session-bc1p')).toBeNull();
  });

  /** What the storage of a wallet in use holds beside its state. */
  const beside = {
    logs: ['a line'],
    backgroundAnalyticsRequests: [{ eventName: 'an event of the first' }],
    addressMonitorStore: [{ accountIndex: 0, address: 'bc1first' }],
    REACT_QUERY_OFFLINE_CACHE: '{"json":"an answer about the first"}',
    cat21LeatherNoticeHidden: true,
    [CONNECTED_SITES_KEY]: [
      {
        origin: 'https://cats.example',
        fingerprint: FIRST_FINGERPRINT,
        accountIndex: 0,
        lastConnected: '2026-01-01T00:00:00.000Z',
      },
    ],
  };
  async function heldOf() {
    const { takeList, ANALYTICS_QUEUE_KEY } = await import('@shared/storage/appended-lists');
    const { getLogsFromBrowserStorage } = await import('@shared/logger-storage');
    const { readUnlock } = await import('@shared/storage/goes-with-wallet');
    const { readConnectedSites } = await import('@shared/connected-sites');
    const local = browser.local.all();
    return {
      limits: await limitsNow(),
      sites: await readConnectedSites(),
      logsOfFirst: (await getLogsFromBrowserStorage()).filter(line => String(line) === 'a line'),
      queue: (await takeList(ANALYTICS_QUEUE_KEY)) ?? null,
      addresses: local.addressMonitorStore ?? null,
      cache: local.REACT_QUERY_OFFLINE_CACHE ?? null,
      notice: local.cat21LeatherNoticeHidden ?? null,
      unlock: await readUnlock(),
    };
  }
  const nothing = {
    limits: {},
    sites: [],
    logsOfFirst: [],
    queue: null,
    addresses: null,
    cache: null,
    notice: null,
    unlock: {},
  };

  let windowEnd = Promise.withResolvers<void>();
  it.each([
    ['the local rest could not be removed', 'local', () => Promise.reject(new Error('IO error'))],
    ['the session could not be removed', 'session', () => Promise.reject(new Error('IO error'))],
    ['the window ended before', 'session', () => windowEnd.promise],
  ] as const)('has nothing of the other one when %s', async (label, area, remove) => {
    windowEnd = Promise.withResolvers();
    const page = await lockedWithPolicy();
    const firstId = page.wallet.ownWalletId();
    await browser.local.put(beside);
    const session = {
      encryptionKey: 'key of the first',
      walletUnlocked: true,
      walletUnlockId: `${firstId}:an unlock`,
    };
    await browser.session.put(session);
    page.restore(SECOND, false);
    const isEnding = label === 'the window ended before';
    // The worker locks the first one before: the window ends once the new one is stored.
    browser[area].before.set('remove', () =>
      isEnding && storedName(page) === firstId ? undefined : remove()
    );
    // The new wallet is not unlocked either: that would write over the session.
    browser.session.before.set('set', () => Promise.reject(new Error('IO error')));
    const setting = page.setPassword('new password');
    await vi.waitFor(() => expect(storedName(page)).not.toBe(firstId), 30_000);

    if (isEnding) {
      // With the window goes the lock it holds.
      Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
      browser.session.before.delete('remove');
    }
    const next = await openWindow();
    expect(await heldOf()).toEqual(nothing);
    expect(JSON.stringify(browser.local.all()[ROOT])).not.toContain(FIRST_FINGERPRINT);
    expect(browser.local.all()['cat21:spend-ledger']).toEqual({ sats: 9 });
    browser.session.before.clear();
    browser.local.before.clear();
    // An older window that still writes its unlock.
    await browser.session.put(session);
    expect(await heldOf()).toEqual(nothing);
    await expect(next.unlock('first password')).rejects.toThrow();
    await next.unlock('new password');
    expect(next.keysInMemory()).toHaveLength(1);
    expect(next.keysInMemory()).not.toContain(FIRST_FINGERPRINT);
    // The window that ended still runs here. Left alone it goes on at its time limit, in the
    // storage of a later case.
    windowEnd.resolve();
    await setting;
  });

  it.each([
    { restored: 'another', phrase: SECOND, isSame: false },
    { restored: 'the same', phrase: FIRST, isSame: true },
  ])('ends what the service worker does for another one only: $restored', async row => {
    const page = await lockedWithPolicy();
    const before = page.wallet.ownWalletId();
    const answer = {
      documentId: 'a page',
      tabId: 7,
      origin: 'https://site.example',
      response: { id: 'of the first', error: { code: 4001, message: 'closed' } },
      keptAt: Date.now(),
    };
    await browser.session.put({ 'undelivered-answer-1': answer });
    page.restore(row.phrase, row.isSame);
    await page.setPassword('new password');
    // It ended while the one before was still stored, and the site has its last answer.
    expect(endedWhile).toEqual(row.isSame ? [] : [before]);
    expect(toSite.mock.calls).toEqual(
      row.isSame ? [] : [[7, answer.response, { documentId: 'a page' }]]
    );
    expect(storedName(page)).not.toBe(before);
  });

  it('that could not be stored leaves the other one, with its password', async () => {
    const page = await lockedWithPolicy();
    const before = browser.local.all();
    page.restore(SECOND, false);
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    await expect(page.setPassword('new password')).rejects.toMatchObject({ refusal: 'silent' });
    browser.local.before.delete('set');
    expect(JSON.stringify(browser.local.all()[ROOT])).toBe(JSON.stringify(before[ROOT]));
    const next = await openWindow();
    await next.unlock('first password');
    expect(next.keysInMemory()).toEqual([FIRST_FINGERPRINT]);
  });

  it('is refused when the stored wallet is another one than the person confirmed', async () => {
    const page = await lockedWithPolicy();
    page.restore(SECOND, false);
    const other = await openWindow();
    // The end of the search is a write of its own, after the one compared here.
    search.result = () => new Promise<number>(() => undefined);
    other.restore(FIRST, true);
    await other.setPassword('other password');
    await other.flush();
    const before = browser.local.all();
    await expect(page.setPassword('new password')).rejects.toMatchObject({ refusal: 'changed' });
    expect(browser.local.all()).toEqual(before);
  });
});
