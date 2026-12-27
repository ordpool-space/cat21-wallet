import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { withNothingBeside } from '@tests/unit/nothing-beside';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateToRenameKeysStoreModule } from './migrations/migrate-1-2';
import { migrateMultiWalletSupport } from './migrations/migrate-2-3';
import { walletIdOf } from './wallet-of-window';

function wallet(secret: string, { salt = `${secret} salt`, id = 'a1b2c3d4', index = 0 } = {}) {
  return {
    wallets: { ids: [id], entities: { [id]: { fingerprint: id, type: 'software' } } },
    softwareKeys: {
      ids: [id],
      entities: { [id]: { type: 'software', id, encryptedSecretKey: secret } },
      salt,
    },
    keychains: { ids: [], entities: {} },
    active: { account: { fingerprint: id, accountIndex: index } },
  };
}
const none = {
  wallets: { ids: [], entities: {} },
  softwareKeys: { ids: [], entities: {} },
  keychains: { ids: [], entities: {} },
  settings: { theme: 'dark' },
};
const one = wallet('one');
const two = wallet('two', { id: 'b2c3d4e5' });

let browser: ReturnType<typeof browserStorage>;
beforeEach(() => {
  browser = browserStorage();
  const locks = lockManager();
  vi.stubGlobal('chrome', { storage: browser.chromeStorage });
  vi.stubGlobal('navigator', { locks });
});
afterEach(() => vi.unstubAllGlobals());

/** Every window has a module of its own, over the one storage and the one lock manager. */
async function openWindow() {
  vi.resetModules();
  const opened = withNothingBeside(await import('./wallet-of-window'));
  await opened.openStoredWallet();
  opened.endStart('loaded');
  return opened;
}
type Window = Awaited<ReturnType<typeof openWindow>>;
function stored() {
  return browser.local.all()['persist:root'];
}
/** The name of the wallet that is stored. */
function storedId() {
  return String(walletIdOf(stored()));
}
function whileShown() {
  return undefined;
}

/** What begins anew with a wallet has specs of its own (`agent-limits.new-wallet.spec.ts`). */
function nothingBeside() {
  return {};
}
function refused(refusal: string) {
  return expect.objectContaining({ name: 'StoredWalletError', refusal });
}

describe('which wallet a state holds', () => {
  it('names another one for each stored Secret Key, and none for settings alone', () => {
    const names = [one, two, wallet('one', { salt: 'another' })].map(walletIdOf);
    expect(new Set(names).size).toBe(3);
    expect(walletIdOf(none)).toBeNull();
    expect(walletIdOf(undefined)).toBeNull();
  });

  it('keeps the name when the fingerprint, the account or the settings change', () => {
    expect(walletIdOf({ ...wallet('one', { id: '00000000', index: 4 }), settings: 1 })).toBe(
      walletIdOf(one)
    );
  });

  it('keeps the name through every layout', () => {
    const key = { type: 'software', id: 'default', encryptedSecretKey: 'one', salt: 'one salt' };
    const first = {
      chains: { stx: { default: { currentAccountIndex: 0 } } },
      keys: { ids: ['default'], entities: { default: key } },
    };
    const asText = JSON.stringify(
      Object.fromEntries(
        Object.entries(first).map(([name, slice]) => [name, JSON.stringify(slice)])
      )
    );
    const second = migrateToRenameKeysStoreModule(first);
    const third = migrateMultiWalletSupport(second);
    expect([asText, first, second, third].map(walletIdOf)).toEqual(
      Array.from({ length: 4 }, () => walletIdOf(one))
    );
  });
});

describe('the state a window stores', () => {
  it.each([
    ['settings alone', none],
    ['another wallet', two],
  ])('leaves the stored wallet when it holds %s', async (_, state) => {
    const older = await openWindow();
    const window = await openWindow();
    await window.createStoredWallet(one, whileShown, nothingBeside);
    await expect(older.writeOwnState(state)).rejects.toEqual(refused('changed'));
    expect(stored()).toEqual(one);
  });

  it('is stored from each window of the same wallet, also once its fingerprint is known', async () => {
    await browser.local.put({ 'persist:root': wallet('one', { id: '00000000' }) });
    const windows = [await openWindow(), await openWindow()];
    const known = wallet('one', { index: 1 });
    await windows[0].writeOwnState(known);
    expect(stored()).toEqual(known);
    const older = wallet('one', { id: '00000000', index: 2 });
    await windows[1].writeOwnState(older);
    expect(stored()).toEqual(older);
    const last = wallet('one', { index: 3 });
    await windows[0].writeOwnState(last);
    expect(stored()).toEqual(last);
  });

  it('does not bring back a wallet that was removed', async () => {
    await browser.local.put({ 'persist:root': one });
    const window = await openWindow();
    const other = await openWindow();
    await other.removeStoredWallet(storedId(), {
      keep: [],
      isOfSession: () => false,
      fresh: () => ({}),
      whenNotFresh: whileShown,
      whenLeft: whileShown,
    });
    await expect(window.writeOwnState(one)).rejects.toEqual(refused('changed'));
    expect(stored()).toBeUndefined();
  });

  it.each([
    ['settings', none],
    ['a wallet from an earlier storage', one],
  ])('is stored in an empty storage: %s', async (_, state) => {
    const window = await openWindow();
    await window.writeOwnState(state);
    expect(stored()).toEqual(state);
  });

  it('is stored after the wallet of this window was removed, and then a new wallet', async () => {
    await browser.local.put({ 'persist:root': one });
    const window = await openWindow();
    // The service worker removes it, and answers the window.
    await window.removeOwnWallet(async id => {
      const { removeStoredWallet } = await openWindow();
      await removeStoredWallet(id, {
        keep: [],
        isOfSession: () => false,
        fresh: () => ({}),
        whenNotFresh: whileShown,
        whenLeft: whileShown,
      });
    });
    await window.writeOwnState(none);
    await window.createStoredWallet(two, whileShown, nothingBeside);
    expect(stored()).toEqual(two);
  });

  it.each([
    ['its state', (window: Window) => window.writeOwnState(one)],
    ['a new wallet', (window: Window) => window.createStoredWallet(one, whileShown, nothingBeside)],
  ])('does not bring back a wallet it stored itself with %s', async (_, storeOne) => {
    const window = await openWindow();
    await storeOne(window);
    expect(stored()).toEqual(one);
    const other = await openWindow();
    await other.removeStoredWallet(storedId(), {
      keep: [],
      isOfSession: () => false,
      fresh: () => ({}),
      whenNotFresh: whileShown,
      whenLeft: whileShown,
    });
    await expect(window.writeOwnState(one)).rejects.toEqual(refused('changed'));
    expect(stored()).toBeUndefined();
  });
});

describe('a new wallet', () => {
  it('is written once and whole', async () => {
    const window = await openWindow();
    await window.createStoredWallet(one, whileShown, nothingBeside);
    expect(browser.local.writes).toEqual([{ 'persist:root': one }]);
  });

  it('goes to one of two windows that store theirs in the same moment', async () => {
    const windows = [await openWindow(), await openWindow()];
    const ended = await Promise.allSettled([
      windows[0].createStoredWallet(one, whileShown, nothingBeside),
      windows[1].createStoredWallet(two, whileShown, nothingBeside),
    ]);
    expect(ended).toEqual([
      { status: 'fulfilled', value: undefined },
      { status: 'rejected', reason: refused('changed') },
    ]);
    expect(stored()).toEqual(one);
  });

  it('is not written when its page says no in the step that writes', async () => {
    const window = await openWindow();
    const no = new Error('left');
    await expect(
      window.createStoredWallet(
        one,
        () => {
          throw no;
        },
        nothingBeside
      )
    ).rejects.toBe(no);
    expect(browser.local.writes).toEqual([]);
  });

  it.each([
    ['was not taken', 'silent', () => Promise.reject(new Error('full'))],
    ['cannot be read back', 'unknown', () => void browser.local.before.set('get', failing)],
  ])('is told apart when the write %s', async (_, refusal, atWrite) => {
    const window = await openWindow();
    browser.local.before.set('set', atWrite);
    await expect(window.createStoredWallet(one, whileShown, nothingBeside)).rejects.toEqual(
      refused(refusal)
    );
  });

  it('is not told as stored when another one is read back', async () => {
    const window = await openWindow();
    browser.local.before.set('get', () =>
      browser.local.writes.length > 0 ? browser.local.put({ 'persist:root': two }) : undefined
    );
    await expect(window.createStoredWallet(one, whileShown, nothingBeside)).rejects.toEqual(
      refused('unknown')
    );
    expect(stored()).toEqual(two);
  });

  it('is not written where the storage cannot be read', async () => {
    const window = await openWindow();
    browser.local.before.set('get', failing);
    await expect(window.createStoredWallet(one, whileShown, nothingBeside)).rejects.toEqual(
      refused('unreadable')
    );
    expect(browser.local.writes).toEqual([]);
  });

  it('can follow a write that failed, since the lock is free again', async () => {
    const window = await openWindow();
    browser.local.before.set('set', failing);
    await expect(window.createStoredWallet(one, whileShown, nothingBeside)).rejects.toEqual(
      refused('silent')
    );
    browser.local.before.delete('set');
    await window.createStoredWallet(two, whileShown, nothingBeside);
    expect(stored()).toEqual(two);
  });
});

function failing() {
  throw new Error('no answer');
}

describe('a wallet in place of the stored one', () => {
  it('takes it over in one write, and only from the wallet that was named', async () => {
    await browser.local.put({ 'persist:root': one });
    const window = await openWindow();
    const replacedId = storedId();
    await window.replaceStoredWallet(two, { replacedId, other: null, beforeWrite: whileShown });
    expect(browser.local.writes).toEqual([{ 'persist:root': two }]);
    await expect(
      window.replaceStoredWallet(wallet('three'), {
        replacedId,
        other: null,
        beforeWrite: whileShown,
      })
    ).rejects.toEqual(refused('changed'));
    expect(stored()).toEqual(two);
  });

  it('leaves the stored one when the write fails', async () => {
    await browser.local.put({ 'persist:root': one });
    const window = await openWindow();
    browser.local.before.set('set', failing);
    await expect(
      window.replaceStoredWallet(two, {
        replacedId: storedId(),
        other: null,
        beforeWrite: whileShown,
      })
    ).rejects.toEqual(refused('silent'));
    expect(stored()).toEqual(one);
  });

  it('leaves the stored one when its page says no in the step that writes', async () => {
    await browser.local.put({ 'persist:root': one });
    const before = JSON.stringify(browser.local.all());
    const window = await openWindow();
    const no = new Error('left');
    await expect(
      window.replaceStoredWallet(two, {
        replacedId: storedId(),
        other: null,
        beforeWrite() {
          throw no;
        },
      })
    ).rejects.toBe(no);
    expect(browser.local.writes).toEqual([]);
    expect(JSON.stringify(browser.local.all())).toBe(before);
  });
});

describe('the removal', () => {
  it('takes the named wallet, its key of the session and the rest of the local storage', async () => {
    browser = browserStorage({
      local: { 'persist:root': one, cache: 1, ledger: 2 },
      session: { encryptionKey: 'key', notes: 3 },
    });
    vi.stubGlobal('chrome', { storage: browser.chromeStorage });
    const window = await openWindow();
    await window.removeStoredWallet(storedId(), {
      keep: ['ledger'],
      isOfSession: name => name === 'encryptionKey',
      fresh: () => ({}),
      whenNotFresh: whileShown,
      whenLeft: whileShown,
    });
    expect([browser.local.all(), browser.session.all()]).toEqual([{ ledger: 2 }, { notes: 3 }]);
  });

  it.each([[walletIdOf(two)], [null]])('leaves another wallet: %s', async id => {
    await browser.local.put({ 'persist:root': one });
    const window = await openWindow();
    await expect(
      window.removeStoredWallet(id, {
        keep: [],
        isOfSession: () => false,
        fresh: () => ({}),
        whenNotFresh: whileShown,
        whenLeft: whileShown,
      })
    ).rejects.toEqual(refused('changed'));
    expect(stored()).toEqual(one);
  });
});
