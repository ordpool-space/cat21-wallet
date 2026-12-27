/**
 * @test-kind integration
 * Real:   wallet-of-window.ts, goes-with-wallet.ts, agent-limits.ts
 * Faked:  the browser's storage and lock manager
 * Proves: a wallet that takes the place of another one begins without spending limits
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { withNothingBeside } from '@tests/unit/nothing-beside';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isAgentModeOn } from '@shared/cat21/agent-limits';
import {
  AGENT_LIMITS_KEY,
  AGENT_LIMITS_MOVED_KEY,
  AGENT_MODE_OFF_KEY,
  agentModeOffKey,
} from '@shared/storage/agent-limits-keys';
import { SPEND_LEDGER_DAMAGED_KEY, SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';
import { walletIdOf } from '@shared/storage/wallet-of-window';

import { createAgentLimits } from './agent-limits';
import { createOneAtATime } from './one-at-a-time';
import { createSpendLedger } from './spend-ledger';

const ROOT = 'persist:root';
const ACCOUNT = 'e87a850b:0';
const LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
const NEXT = { ...LIMITS, maxSpendPerActionSats: 77_777 };

/** A stored wallet whose state still holds limits of its own. */
function walletRoot(encryptedSecretKey: string, policies: object = { [ACCOUNT]: LIMITS }) {
  return {
    agentPolicy: { policies, spentToday: {} },
    softwareKeys: {
      ids: ['e87a850b'],
      entities: { e87a850b: { type: 'software', id: 'e87a850b', encryptedSecretKey } },
      salt: `salt of ${encryptedSecretKey}`,
    },
    wallets: { ids: ['e87a850b'], entities: { e87a850b: { fingerprint: 'e87a850b' } } },
    _persist: { version: 3, rehydrated: true },
  };
}
const SPENT = { carriedOver: true, accounts: { [ACCOUNT]: { dayKey: '2026-12-25', sats: 900 } } };
/** As it stays once a damaged ledger has ended. */
const DAMAGED = { day: null };
const stays = { [SPEND_LEDGER_KEY]: SPENT, [SPEND_LEDGER_DAMAGED_KEY]: DAMAGED };

let browser: ReturnType<typeof browserStorage>;

beforeEach(() => {
  vi.resetModules();
  browser = browserStorage({
    local: {
      [ROOT]: walletRoot('first'),
      [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT]: LIMITS }, toCheck: [], of: 'first' },
      [AGENT_LIMITS_MOVED_KEY]: 'first',
      [agentModeOffKey('e87a850b:1')]: true,
      ...stays,
    },
    session: { [AGENT_MODE_OFF_KEY]: ['e87a850b:1'], 'cat21:spent-coins': 'notes' },
  });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The limits as a service worker reads them. */
function limits() {
  return createAgentLimits({
    local: browser.chromeStorage.local,
    session: browser.chromeStorage.session,
    oneAtATime: createOneAtATime(),
    accountsWithSpend: () => Promise.resolve([ACCOUNT]),
  });
}
/** An agent's spend, booked by the next service worker if the limits allow it. */
function bookForAgent(accountId: string) {
  const oneAtATime = createOneAtATime();
  const stored = limits();
  const ledger = createSpendLedger({
    local: browser.chromeStorage.local,
    now: () => new Date('2026-12-25T12:00:00Z'),
    oneAtATime,
  });
  return ledger.bookIfAllowed(accountId, 1, async () =>
    isAgentModeOn(await stored.readFor(accountId))
  );
}
async function removeWallet() {
  const { clearChromeStorage } = await import('@shared/storage/goes-with-wallet');
  await clearChromeStorage(walletIdOf(walletRoot('first')));
}
async function openWindow() {
  const page = withNothingBeside(await import('@shared/storage/wallet-of-window'));
  await page.openStoredWallet();
  page.endStart('loaded');
  return page;
}
async function replaceWallet(root: unknown, isSameWallet = false) {
  const page = await openWindow();
  const { goesWithWallet } = await import('@shared/storage/goes-with-wallet');
  await page.replaceStoredWallet(root, {
    replacedId: walletIdOf(walletRoot('first')) ?? '',
    other: isSameWallet ? null : goesWithWallet,
    beforeWrite: () => undefined,
  });
}
async function createWallet(page: Awaited<ReturnType<typeof openWindow>>, root: unknown) {
  const { goesWithWallet } = await import('@shared/storage/goes-with-wallet');
  await page.createStoredWallet(root, () => undefined, goesWithWallet.fresh);
}
function mark() {
  return browser.local.all()[AGENT_LIMITS_MOVED_KEY];
}
const none = { accounts: {}, toCheck: [], of: expect.any(String) };

describe('a removed wallet', () => {
  it('leaves no limits, only that they begin anew', async () => {
    const before = limits();
    expect(await before.readFor(ACCOUNT)).toEqual(LIMITS);
    await removeWallet();
    expect(browser.local.all()).toEqual({
      ...stays,
      [AGENT_LIMITS_KEY]: none,
      [AGENT_LIMITS_MOVED_KEY]: expect.stringMatching(/^[\da-f-]{36}$/u),
    });
    expect(browser.session.all()).toEqual({ 'cat21:spent-coins': 'notes' });
    // The service worker from before reads no others than a new one.
    expect(await before.readFor(ACCOUNT)).toBe('none');
    expect(await limits().readFor(ACCOUNT)).toBe('none');
  });

  it('the next one has none, whatever its state holds', async () => {
    await removeWallet();
    const page = await openWindow();
    await createWallet(page, walletRoot('second'));
    expect(await limits().readFor(ACCOUNT)).toBe('none');
    expect(browser.local.all()[AGENT_LIMITS_KEY]).toEqual(none);
  });

  it('is never there with limits that have begun anew only in part', async () => {
    let atRemoval: Record<string, unknown> | undefined;
    browser.local.before.set('remove', () => {
      atRemoval ??= browser.local.all();
    });
    await removeWallet();
    // Written before the wallet goes, so a worker that ends right here leaves both.
    expect(atRemoval).toMatchObject({ [ROOT]: walletRoot('first') });
    expect(atRemoval?.[AGENT_LIMITS_KEY]).toEqual(none);
    expect(mark()).not.toBe('first');
  });

  it('is gone also when the limits cannot begin anew, and they go with it', async () => {
    const { logger } = await import('@shared/logger');
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    await removeWallet();
    browser.local.before.delete('set');
    expect(browser.local.all()).toEqual(stays);
    expect(error).toHaveBeenCalledWith('The spending limits did not begin anew', {
      error: 'Error: QUOTA_BYTES',
    });

    const page = await openWindow();
    await createWallet(page, walletRoot('second', {}));
    expect(await limits().read()).toEqual({ accounts: {}, others: 'none', toCheck: [] });
    expect(await limits().readFor(ACCOUNT)).toBe('none');
  });

  it('that could not be removed stays, without limits', async () => {
    browser.local.before.set('remove', () => Promise.reject(new Error('IO error')));
    await expect(removeWallet()).rejects.toMatchObject({ refusal: 'unknown' });
    browser.local.before.delete('remove');
    expect(browser.local.all()).toMatchObject({
      [ROOT]: walletRoot('first'),
      ...stays,
    });
    expect(browser.local.all()[AGENT_LIMITS_KEY]).toEqual(none);
    expect(await limits().readFor(ACCOUNT)).toBe('none');
  });

  it('ends the hold on agent mode also when the session cannot be listed', async () => {
    const { logger } = await import('@shared/logger');
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    browser.session.before.set('get', () => Promise.reject(new Error('IO error')));
    await removeWallet();
    browser.session.before.delete('get');
    expect(browser.session.all()).toEqual({ 'cat21:spent-coins': 'notes' });
  });
});

describe('a damaged wallet that is removed', () => {
  function damagedRoot() {
    const root = walletRoot('');
    return { ...root, softwareKeys: { ...root.softwareKeys, salt: undefined } };
  }
  async function removeDamaged() {
    const { clearChromeStorage } = await import('@shared/storage/goes-with-wallet');
    const page = withNothingBeside(await import('@shared/storage/wallet-of-window'));
    await clearChromeStorage(page.DAMAGED);
  }

  it('leaves limits that begin anew, too', async () => {
    await browser.local.put({ [ROOT]: damagedRoot() });
    await removeDamaged();
    expect(browser.local.all()).toEqual({
      ...stays,
      [AGENT_LIMITS_KEY]: none,
      [AGENT_LIMITS_MOVED_KEY]: expect.stringMatching(/^[\da-f-]{36}$/u),
    });
    expect(await limits().readFor(ACCOUNT)).toBe('none');
  });

  it('is not one that can be read: its limits stay', async () => {
    const before = browser.local.all();
    await expect(removeDamaged()).rejects.toMatchObject({ refusal: 'changed' });
    expect(browser.local.all()).toEqual(before);
    expect(browser.local.writes).toEqual([]);
  });
});

describe('a wallet in place of another one', () => {
  it('begins without limits in the step that stores it, whatever its state holds', async () => {
    const writes = browser.local.writes.length;
    await replaceWallet(walletRoot('second'));
    expect(browser.local.writes).toHaveLength(writes + 1);
    expect(browser.local.writes.at(-1)).toMatchObject({
      [ROOT]: walletRoot('second'),
      [AGENT_LIMITS_MOVED_KEY]: expect.stringMatching(/^[\da-f-]{36}$/u),
      [agentModeOffKey('e87a850b:1')]: null,
    });
    expect(browser.local.writes.at(-1)?.[AGENT_LIMITS_KEY]).toEqual(none);
    expect(await limits().readFor(ACCOUNT)).toBe('none');
    const { removeLeftOver } = await import('@shared/storage/goes-with-wallet');
    const begun = mark();
    await removeLeftOver();
    expect(mark()).toBe(begun);
    expect(await limits().readFor(ACCOUNT)).toBe('none');
    expect(browser.local.all()).toMatchObject(stays);
    expect(browser.session.all()).toEqual({ 'cat21:spent-coins': 'notes' });
  });

  it('that could not be stored leaves the limits of the other one', async () => {
    const page = await openWindow();
    const before = browser.local.all();
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    const { goesWithWallet } = await import('@shared/storage/goes-with-wallet');
    await expect(
      page.replaceStoredWallet(walletRoot('second'), {
        replacedId: walletIdOf(walletRoot('first')) ?? '',
        other: goesWithWallet,
        beforeWrite: () => undefined,
      })
    ).rejects.toMatchObject({ refusal: 'silent' });
    browser.local.before.delete('set');
    expect(browser.local.all()).toEqual(before);
    expect(await limits().readFor(ACCOUNT)).toEqual(LIMITS);
  });

  it('with the same Secret Key keeps its limits', async () => {
    await replaceWallet(walletRoot('again'), true);
    expect(mark()).toBe('first');
    expect(await limits().readFor(ACCOUNT)).toEqual(LIMITS);
  });
});

describe('a save that lands after another wallet took the place and its service worker ended', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A save that is under way when its service worker ends; answers how its write lands. */
  async function saveUnderWay() {
    const written = Promise.withResolvers<Record<string, unknown>>();
    const { local, session } = browser.chromeStorage;
    const ending = createAgentLimits({
      local: {
        get: (keys: string | string[]) => local.get(keys),
        set(items) {
          written.resolve(structuredClone(items));
          return new Promise(() => undefined);
        },
      },
      session,
      oneAtATime: createOneAtATime(),
      accountsWithSpend: () => Promise.resolve([]),
    });
    void ending.save(ACCOUNT, NEXT, LIMITS);
    const items = await written.promise;
    expect(items).toMatchObject({ [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT]: NEXT } } });
    return () => browser.local.put(items);
  }

  it.each([
    {
      name: 'a removal and the same Secret Key again',
      async change() {
        await removeWallet();
        const page = await openWindow();
        await createWallet(page, walletRoot('first'));
      },
    },
    { name: 'a replacement', change: () => replaceWallet(walletRoot('second')) },
  ])('$name: its limits do not count', async ({ change }) => {
    const land = await saveUnderWay();
    await change();
    expect(await limits().readFor(ACCOUNT)).toBe('none');
    await land();
    const now = await limits().readFor(ACCOUNT);
    expect(now).toBe('unreadable');
    expect(isAgentModeOn(now)).toBe(false);
    await expect(bookForAgent(ACCOUNT)).rejects.toMatchObject({ reason: 'over-limit' });
  });

  it('the same wallet still there: they count', async () => {
    const land = await saveUnderWay();
    await land();
    expect(await limits().readFor(ACCOUNT)).toEqual(NEXT);
    expect(await bookForAgent(ACCOUNT)).toBe(901);
  });
});

describe('limits that are stored while the wallet goes', () => {
  /** An account the first wallet has no limits for. */
  const OTHER = 'e87a850b:5';

  async function restoreSameKey() {
    const page = await openWindow();
    await createWallet(page, walletRoot('again', {}));
  }

  /** A service worker, its line of steps, and how it ends: it reads nothing from then on. */
  function serviceWorker(local: Pick<typeof browser.chromeStorage.local, 'get' | 'set'>) {
    let hasEnded = false;
    const oneAtATime = createOneAtATime();
    const store = createAgentLimits({
      local: {
        get: (keys: string | string[]) =>
          hasEnded ? new Promise(() => undefined) : local.get(keys),
        set: items => local.set(items),
      },
      session: browser.chromeStorage.session,
      oneAtATime,
      accountsWithSpend: () => Promise.resolve([]),
    });
    function end() {
      hasEnded = true;
    }
    return { end, oneAtATime, store };
  }

  /** A save of the first limits of an account that waits for its turn. */
  async function firstSaveInLine() {
    const { oneAtATime, store } = serviceWorker(browser.chromeStorage.local);
    expect(await store.readFor(OTHER)).toBe('none');
    const turn = Promise.withResolvers<void>();
    void oneAtATime(() => turn.promise);
    const answer = store.save(OTHER, NEXT, 'none');
    return {
      takeTurn() {
        turn.resolve();
        return answer;
      },
    };
  }

  /** The local storage, whose first write of the limits lands only when it is told to. */
  function lateLocal() {
    const { local } = browser.chromeStorage;
    const asked = Promise.withResolvers<void>();
    const landing = Promise.withResolvers<void>();
    const landed = Promise.withResolvers<void>();
    let isFirst = true;
    return {
      get: (keys: string | string[]) => local.get(keys),
      async set(items: Record<string, unknown>) {
        const isLate = isFirst && AGENT_LIMITS_KEY in items;
        if (isLate) {
          isFirst = false;
          asked.resolve();
          await landing.promise;
        }
        await local.set(items);
        if (isLate) landed.resolve();
      },
      asked: asked.promise,
      land() {
        landing.resolve();
        return landed.promise;
      },
    };
  }

  async function expectNoLimits(accountId: string) {
    expect(await limits().readFor(accountId)).toBe('none');
    await expect(bookForAgent(accountId)).rejects.toMatchObject({ reason: 'over-limit' });
  }

  it('a first save whose turn comes after the removal: the same Secret Key has none', async () => {
    const save = await firstSaveInLine();
    await removeWallet();
    await save.takeTurn();
    await restoreSameKey();
    await expectNoLimits(OTHER);
  });

  it('a first save whose turn comes after the same Secret Key: it stores nothing', async () => {
    const save = await firstSaveInLine();
    await removeWallet();
    await restoreSameKey();
    const before = browser.local.all();
    expect(await save.takeTurn()).toEqual({ outcome: 'changed', stored: 'none' });
    expect(browser.local.all()).toEqual(before);
    await expectNoLimits(OTHER);
  });

  it('a first save whose turn comes with the same wallet there is stored', async () => {
    const save = await firstSaveInLine();
    expect(await save.takeTurn()).toEqual({ outcome: 'stored' });
    expect(await limits().readFor(OTHER)).toEqual(NEXT);
  });

  it.each([
    ['a first save', OTHER, 'none' as const],
    ['a changed form', ACCOUNT, LIMITS],
  ])('%s of a window whose wallet is gone', async (_, accountId, openedWith) => {
    const { store } = serviceWorker(browser.chromeStorage.local);
    await removeWallet();
    await store.save(accountId, NEXT, openedWith);
    await restoreSameKey();
    await expectNoLimits(accountId);
  });

  it.each([
    ['its service worker goes on', false],
    ['its service worker ended', true],
  ])('the limits of the state that move in late: %s', async (_, isEnded) => {
    await browser.chromeStorage.local.remove([AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY]);
    const local = lateLocal();
    const worker = serviceWorker(local);
    const read = worker.store.readFor(ACCOUNT);
    await local.asked;
    await removeWallet();
    if (isEnded) worker.end();
    await local.land();
    if (!isEnded) await read;
    await restoreSameKey();
    await expectNoLimits(ACCOUNT);
  });

  it.each([[7], [{ name: 'first' }]])('a save beside the mark %j is stored', async mark => {
    await browser.local.put({ [AGENT_LIMITS_MOVED_KEY]: mark });
    expect(await limits().save(ACCOUNT, NEXT, 'unreadable')).toEqual({ outcome: 'stored' });
    expect(await limits().readFor(ACCOUNT)).toEqual(NEXT);
  });

  it('a save beside a mark that cannot be read, which lands late', async () => {
    await browser.local.put({ [AGENT_LIMITS_MOVED_KEY]: 7 });
    const local = lateLocal();
    const worker = serviceWorker(local);
    void worker.store.save(ACCOUNT, NEXT, 'unreadable');
    await local.asked;
    await removeWallet();
    worker.end();
    await local.land();
    await restoreSameKey();
    await expectNoLimits(ACCOUNT);
  });

  it('the limits of the state that move in between the two steps of a removal', async () => {
    await browser.chromeStorage.local.remove([AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY]);
    const local = lateLocal();
    const read = serviceWorker(local).store.readFor(ACCOUNT);
    await local.asked;
    browser.local.before.set('remove', async () => {
      browser.local.before.delete('remove');
      await local.land();
      await read;
    });
    await removeWallet();
    await restoreSameKey();
    await expectNoLimits(ACCOUNT);
  });
});

it('limits that do not name what they belong to cannot be read', async () => {
  const stored = { accounts: { [ACCOUNT]: LIMITS }, toCheck: [] };
  await browser.local.put({ [AGENT_LIMITS_KEY]: { ...stored, of: 'first' } });
  expect(await limits().readFor(ACCOUNT)).toEqual(LIMITS);
  await browser.local.put({ [AGENT_LIMITS_KEY]: stored });
  expect(await limits().readFor(ACCOUNT)).toBe('unreadable');
});
