/**
 * @test-kind unit
 * Real:   wallet-of-window.ts, wallet-copy.ts, compare-stored-wallet.ts, one set per window
 * Faked:  the browser's storage, database and lock manager, one of each for all windows
 * Proves: a wallet that is there is not lost, and one that is gone does not come back
 *
 * "Broken off" is the end of the service worker or the window after a step: nothing of the
 * rest runs. "Each single write" is every call that writes, in either place, one after the other.
 * "A start" is a window that opens; the service worker's start does the same.
 */
import { browserDatabase } from '@tests/unit/browser-database';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { freshLimits } from '@tests/unit/fresh-limits';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { nothingToSay } from './start-outcome';
import { copiedWalletOf } from './wallet-copy';
import { readNotes } from './wallet-notes';
import { walletIdOf } from './wallet-of-window';

vi.mock('./second-copy-switch', () => ({ hasSecondCopy: true }));

/** The writes of a removal, in their order, the first one done after one write. */
const removalSteps = [
  '"begun" noted',
  'the copy emptied',
  'the limits begun anew',
  'the wallet deleted',
  'the unlock ended',
  'the notes',
  'the list of the copy',
];

/**
 * The steps of a new password and of another wallet in place of the stored one, and which of
 * the two opens after each. The third puts the old name on the list of the local storage, and
 * only the last one puts it on the list of the copy.
 */
const changeSteps = [
  { step: 'the lists even', opens: 'old' },
  { step: 'the copy emptied', opens: 'old' },
  { step: 'the wallet stored', opens: 'new' },
  { step: 'the copy made', opens: 'new' },
];
const refusedChanges = {
  'a new password':
    "Your password was not changed, because the wallet's safety copy could not be updated. Close the browser completely, open it again and try once more.",
  'another wallet in place of the stored one':
    'Your wallet was not replaced, because its safety copy could not be updated. Close the browser completely, open it again and try once more.',
};

const ROOT = 'persist:root';
function walletRoot(encryptedSecretKey: string, theme = 'light') {
  const key = { type: 'software', id: 'e87a850b', encryptedSecretKey };
  return {
    settings: { theme },
    softwareKeys: { ids: [key.id], entities: { [key.id]: key }, salt: 'a salt' },
    wallets: { ids: [key.id], entities: { [key.id]: { fingerprint: key.id, type: 'software' } } },
    _persist: { version: 3, rehydrated: true },
  };
}
const A = walletRoot('A');
const B = walletRoot('B');
const ledger = {
  wallets: { ids: ['deadbeef'], entities: { deadbeef: { type: 'ledger' } } },
  _persist: { version: 3, rehydrated: true },
};

let browser: ReturnType<typeof browserStorage>;
let database: ReturnType<typeof browserDatabase>;

function start(local: Record<string, unknown> = {}, copy?: unknown) {
  browser = browserStorage({ local, session: { encryptionKey: 'of the unlock' } });
  database = browserDatabase(copy === undefined ? undefined : { wallet: copy });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  vi.stubGlobal('indexedDB', database.indexedDB);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
}
/** Ticks that no wallet is here, once the window stopped to ask for that. */
async function tick() {
  const { goOnWithoutWallet, startOutcome } = await import('./start-outcome');
  await vi.waitFor(() => expect(startOutcome().stop).toBe('copy-not-known'));
  goOnWithoutWallet();
}
/** One window, or the service worker, with what the wallet itself hands to each step. */
async function newWindow({ isTicked = false } = {}) {
  vi.resetModules();
  const page = await import('./wallet-of-window');
  const { storage } = await import('./storage-driver');
  const { clearChromeStorage, goesWithWallet } = await import('./goes-with-wallet');
  const { besideStoredWallet: beside } = await import('./beside-stored-wallet');
  const read = storage.getItem();
  if (isTicked) await tick();
  await read;
  page.endStart('loaded');
  function whileShown() {
    return undefined;
  }
  return {
    page,
    store: (root: Record<string, unknown>) => storage.setItem('', root),
    create: (root: unknown) =>
      page.createStoredWallet(root, whileShown, goesWithWallet.fresh, beside),
    replace: (root: unknown, isSame: boolean) =>
      page.replaceStoredWallet(root, {
        replacedId: page.ownWalletId() ?? '',
        other: isSame ? null : goesWithWallet,
        beforeWrite: whileShown,
        beside,
      }),
    remove: () => page.removeOwnWallet(clearChromeStorage),
  };
}

afterEach(() => vi.unstubAllGlobals());

const NOTES = 'cat21:wallet-notes';
const CAME_BACK = 'cat21:wallet-came-back';
const nothingNoted = { begun: null, gone: [], isEmptyOnPurpose: false, isBesideUnknownCopy: false };
function idOf(root: unknown) {
  return walletIdOf(root) ?? '';
}
function copyOf(root: unknown, gone: string[] = []) {
  return { version: 1, wallet: root === null ? null : copiedWalletOf(root), gone };
}
function both() {
  return { local: browser.local.all(), copy: database.all() };
}
function nameOfStored() {
  return walletIdOf(browser.local.all()[ROOT]);
}
/** What a window opens, by its name, or why it does not. */
async function opened() {
  vi.resetModules();
  const { storage } = await import('./storage-driver');
  return storage.getItem().then(walletIdOf, (error: unknown) => String(error));
}
/** The start of the service worker. */
async function workerStarts() {
  vi.resetModules();
  const { startStoredWallet } = await import('./start-stored-wallet');
  return startStoredWallet();
}
const damaged = {
  ...A,
  softwareKeys: { ...A.softwareKeys, entities: { x: { type: 'software', id: 'x' } } },
};

function never() {
  return new Promise<void>(() => undefined);
}
function failing(): Promise<void> {
  return Promise.reject(new Error('IO error'));
}
const onPurpose = { ...nothingNoted, isEmptyOnPurpose: true };
/** What a finished removal of the wallet leaves, with every name that is gone. */
function afterRemovalOf(...roots: unknown[]) {
  return { ...freshLimits, [NOTES]: { ...onPurpose, gone: roots.map(idOf) } };
}
/** The same words as A, encrypted anew. */
const A2 = walletRoot('A, under another password');
const C = walletRoot('C');
const besideUnknown = { ...nothingNoted, isBesideUnknownCopy: true };
function asides() {
  const local = Object.entries(browser.local.all());
  return local.filter(([name]) => name.startsWith('cat21:put-aside:')).map(([, entry]) => entry);
}
const begunA = { ...nothingNoted, begun: idOf(A) };
const unreadableCopy = { version: 1, wallet: 'no wallet', gone: [] };
const unreadableWithB = { ...copyOf(B), gone: 'no list' };
function keysOnly(key: Record<string, unknown>) {
  return { version: 1, wallet: { keys: [key] }, gone: [] };
}
/** No wallet can be read in these, and what can be recognised in each is not of the stored one. */
const withPiecesOfB: [string, unknown][] = [
  ['a salt alone', { version: 1, wallet: { salt: 'another salt', keys: [] }, gone: [] }],
  ['an encrypted key without a salt', keysOnly({ encryptedSecretKey: 'B' })],
  [
    'an encrypted key beside the salt of the stored wallet',
    { version: 1, wallet: { salt: 'a salt', keys: [{ encryptedSecretKey: 'B' }] }, gone: [] },
  ],
  ['an encrypted key that is no text', keysOnly({ id: 'e87a850b', encryptedSecretKey: 7 })],
  ['a fingerprint alone', keysOnly({ id: 'cafebabe' })],
  ['an encrypted key somewhere else', { rest: [{ encryptedSecretKey: 'B' }] }],
  ['a list of fingerprints', { wallet: { ids: ['e87a850b', 'cafebabe'] } }],
  ['a fingerprint by that name', { wallet: { fingerprint: 'cafebabe' } }],
  ['its wallet as text', { version: 1, wallet: '{"salt":"another salt","keys":[]}', gone: [] }],
  ['text that is cut off', { version: 1, wallet: '{"salt":"another sa', gone: [] }],
  ['text in text', JSON.stringify(JSON.stringify({ encryptedSecretKey: 'B' }))],
  ['more in it than is looked at', { rest: new Array(10_001).fill('any') }],
  ['a text longer than is looked at', { rest: 'x'.repeat(1_000_001) }],
  // The stored wallet is whole in these, and something of another one is beside it.
  ['the stored wallet, and another key', { ...copyOf(A), rest: { encryptedSecretKey: 'B' } }],
  [
    'the stored wallet, another key and no list',
    { ...copyOf(A), gone: 1, rest: [{ salt: 'of B' }] },
  ],
];
/** Damaged as well, and all that can be recognised in it is of A. */
const withPiecesOfA = {
  version: 1,
  wallet: { salt: 'a salt', keys: [{ id: 'e87a850b', encryptedSecretKey: 'A' }, null] },
  gone: [],
};
/** The same as text, and in a content that has itself in it. */
const asTextOfA = { version: 1, wallet: JSON.stringify(copiedWalletOf(A)), gone: [] };
const turningOfA: Record<string, unknown> = { ...withPiecesOfA };
turningOfA.again = turningOfA;
const unreadableNotes = [
  'no notes',
  { ...nothingNoted, begun: 1 },
  { ...nothingNoted, gone: 'A' },
  { ...nothingNoted, gone: [1] },
  { ...nothingNoted, isEmptyOnPurpose: 1 },
  { ...nothingNoted, isBesideUnknownCopy: 1 },
];

/** The service worker: it removes, and it says who may sign. */
async function worker() {
  vi.resetModules();
  const page = await import('./wallet-of-window');
  const { clearChromeStorage, unlockedSession } = await import('./goes-with-wallet');
  const { unlockedSessionAfter } = await import('./start-stored-wallet');
  return {
    remove: (root: unknown) => clearChromeStorage(walletIdOf(root)),
    removeDamaged: () => clearChromeStorage(page.DAMAGED),
    storedWalletId: page.storedWalletId,
    unlockedSession,
    unlockedSessionAfter,
  };
}
/** The unlock as a window stores it, for the wallet of `root`. */
function unlockOf(root: unknown) {
  return {
    encryptionKey: 'of the unlock',
    walletUnlocked: true,
    walletUnlockId: `${idOf(root)}:an unlock`,
  };
}

/**
 * Runs `step` in a process that ends before the write after the `count`th one, wherever it goes:
 * nothing of the rest runs, and its lock and its transactions go with it. Answers whether the
 * process ended that way. Needs fake timers, so that nothing in it goes on later.
 */
async function isBrokenOffAfter(count: number, step: () => Promise<unknown>) {
  let writes = 0;
  const end = Promise.withResolvers<boolean>();
  function onWrite() {
    if (writes === count) {
      end.resolve(true);
      return never();
    }
    writes += 1;
    return undefined;
  }
  browser.local.before.set('set', onWrite).set('remove', onWrite);
  browser.session.before.set('remove', onWrite);
  database.before.set('store', onWrite).set('delete', onWrite);
  void step().then(
    () => end.resolve(false),
    () => end.resolve(false)
  );
  const isBrokenOff = await end.promise;
  browser.local.before.clear();
  browser.session.before.clear();
  database = browserDatabase(database.all() ?? undefined);
  vi.stubGlobal('indexedDB', database.indexedDB);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  return isBrokenOff;
}

describe('the note that a removal has begun', () => {
  it('is stored and read back before anything goes, and names the wallet, not its words', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const seen = new Array<unknown>();
    database.before.set('store', () => void seen.push(both()));
    browser.local.before.set('remove', () => void seen.push(browser.local.all()));
    await (await worker()).remove(A);
    expect(seen.slice(0, 2)).toEqual([
      { local: { [ROOT]: A, [NOTES]: begunA }, copy: { wallet: copyOf(A) } },
      { ...freshLimits, [ROOT]: A, [NOTES]: begunA },
    ]);
  });
  it('is not written for a removal that names another wallet than the stored one', async () => {
    start({ [ROOT]: A }, copyOf(A));
    await expect((await worker()).remove(B)).rejects.toMatchObject({ refusal: 'changed' });
    expect(browser.local.writes).toEqual([]);
    expect(both()).toEqual({ local: { [ROOT]: A }, copy: { wallet: copyOf(A) } });
  });
  it('is taken back when the removal failed and the wallet is surely there', async () => {
    start({ [ROOT]: A }, copyOf(A));
    browser.local.before.set('remove', failing);
    await expect((await worker()).remove(A)).rejects.toMatchObject({ refusal: 'unknown' });
    expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: A, [NOTES]: nothingNoted });
  });
  it('stays when it cannot be taken back, and the outcome counts as not known', async () => {
    start({ [ROOT]: A }, copyOf(A));
    browser.local.before.set('remove', () => {
      browser.local.before.set('set', failing);
      return failing();
    });
    await expect((await worker()).remove(A)).rejects.toMatchObject({ refusal: 'unknown' });
    expect(browser.local.all()[NOTES]).toEqual(begunA);
  });
  it('stays when nobody can say whether the wallet is still there', async () => {
    start({ [ROOT]: A }, copyOf(A));
    browser.local.before.set('remove', () => {
      browser.local.before.set('get', failing);
      return failing();
    });
    await expect((await worker()).remove(A)).rejects.toMatchObject({ refusal: 'unknown' });
    expect(browser.local.all()[NOTES]).toEqual(begunA);
  });
  it('stays once no wallet is stored, whatever failed after the deletion', async () => {
    start({ [ROOT]: A }, copyOf(A));
    browser.local.before.set('remove', () => void browser.local.before.set('set', failing));
    await (await worker()).remove(A);
    expect(browser.local.all()).toEqual({ ...freshLimits, [NOTES]: begunA });
    expect(browser.session.all()).toEqual({});
    browser.local.before.clear();
    expect(await opened()).toBeNull();
    expect(browser.local.all()).toEqual(afterRemovalOf(A));
  });

  describe('before the deletion, when the storage cannot be read once it was written', () => {
    /** The read that says whether the note is there fails, so the removal ends before anything goes. */
    async function refused(then: () => void) {
      start({ [ROOT]: A }, copyOf(A));
      const { remove } = await worker();
      let reads = 0;
      browser.local.before.set('get', () => {
        if (browser.local.writes.length === 0) return undefined;
        reads += 1;
        if (reads > 1) return undefined;
        then();
        return failing();
      });
      const refusal: unknown = await remove(A).catch((error: unknown) => error);
      browser.local.before.clear();
      expect(browser.local.all()[ROOT]).toEqual(A);
      return refusal;
    }
    it('is taken back, and the refusal says that nothing changed', async () => {
      expect(await refused(() => undefined)).toMatchObject({ refusal: 'unreadable' });
      expect(browser.local.all()[NOTES]).toEqual(nothingNoted);
    });
    it('makes the outcome not known when it cannot be taken back', async () => {
      const refusal = await refused(() => void browser.local.before.set('set', failing));
      expect(refusal).toMatchObject({ refusal: 'unknown' });
      expect(browser.local.all()[NOTES]).toEqual(begunA);
    });
    it('makes the outcome not known when the second read fails too', async () => {
      const refusal = await refused(() => void browser.local.before.set('get', failing));
      expect(refusal).toMatchObject({ refusal: 'unknown' });
      expect(browser.local.all()[NOTES]).toEqual(begunA);
    });
  });

  it('is waited for when it goes, so none lands after the lock was given back', async () => {
    vi.useFakeTimers();
    try {
      start({ [ROOT]: A, logs: ['a line'] }, copyOf(A));
      const answer = Promise.withResolvers<void>();
      browser.local.before.set('remove', () => {
        browser.local.before.set('set', () => answer.promise);
      });
      const locks = lockManager();
      Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
      const { remove } = await worker();
      const removal = remove(A);
      const outcome = expect(removal).rejects.toMatchObject({ refusal: 'unknown' });
      await vi.advanceTimersByTimeAsync(10_000);
      await outcome;
      // The key is gone while the write hangs, and nobody else has a turn.
      expect(browser.session.all()).toEqual({});
      expect(locks.open).toBe(1);
      expect(browser.local.all()[NOTES]).toEqual(begunA);
      answer.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(locks.open).toBe(0);
      expect(browser.local.all()).toEqual(afterRemovalOf(A));
    } finally {
      vi.useRealTimers();
    }
  });

  describe('while it stands', () => {
    async function openedBefore() {
      start({ [ROOT]: A }, copyOf(A));
      await browser.session.put(unlockOf(A));
      const window = await newWindow();
      expect(await window.page.assertOwnWallet()).toEqual(A);
      await browser.local.put({ [NOTES]: begunA });
      return window;
    }
    it('signs nothing in any window, and hands out nothing that was signed before it', async () => {
      const { page } = await openedBefore();
      await expect(page.assertOwnWallet()).rejects.toMatchObject({ refusal: 'unreadable' });
    });
    it('signs nothing for an agent or a site in the service worker', async () => {
      start({ [ROOT]: A }, copyOf(A));
      await browser.session.put(unlockOf(A));
      const { storedWalletId, unlockedSession } = await worker();
      expect(await unlockedSession.get('encryptionKey')).toEqual({
        encryptionKey: 'of the unlock',
      });
      for (const notes of [begunA, 'no notes']) {
        await browser.local.put({ [NOTES]: notes });
        expect(await unlockedSession.get('encryptionKey')).toEqual({});
        expect(await storedWalletId()).toBeNull();
      }
    });
    it('refuses a new password, another wallet and every state', async () => {
      const window = await openedBefore();
      const before = both();
      await expect(window.replace(walletRoot('anew'), true)).rejects.toThrow('unreadable');
      await expect(window.replace(B, false)).rejects.toThrow('unreadable');
      await expect(window.store(walletRoot('A', 'dark'))).rejects.toThrow('unreadable');
      expect(both()).toEqual(before);
    });
    it('is taken back by an unlock that gets its turn before a start', async () => {
      const { page } = await openedBefore();
      const atUnlock = await page.whileUnlocking(() => Promise.resolve(browser.local.all()));
      expect(atUnlock[NOTES]).toEqual(nothingNoted);
      await workerStarts();
      expect(browser.local.all()[ROOT]).toEqual(A);
    });
    it('unlocks nothing when it cannot be taken back', async () => {
      const { page } = await openedBefore();
      browser.local.before.set('set', failing);
      const unlock = vi.fn();
      await expect(page.whileUnlocking(unlock)).rejects.toThrow('IO error');
      expect(unlock).not.toHaveBeenCalled();
      browser.local.before.clear();
      await browser.local.put({ [NOTES]: 'no notes' });
      await expect(page.whileUnlocking(unlock)).rejects.toThrow('unreadable');
      expect(unlock).not.toHaveBeenCalled();
    });
  });
});

describe('a removal', () => {
  it('puts the name on the list, and "on purpose", in one write after the deletion', async () => {
    start({ [ROOT]: A }, copyOf(A));
    await (await worker()).remove(A);
    const { [NOTES]: last, ...others } = browser.local.writes.at(-1) ?? {};
    expect(last).toEqual({ ...onPurpose, gone: [idOf(A)] });
    expect(others).toEqual({});
    for (const { [NOTES]: notes } of browser.local.writes.slice(0, -1))
      expect(notes ?? nothingNoted).toMatchObject({ gone: [] });
  });
  it('leaves no wallet in the copy, both lists, and a start after it offers to make one', async () => {
    start({ [ROOT]: A, [NOTES]: { ...nothingNoted, gone: ['one'] } }, copyOf(A, ['two']));
    await (await worker()).remove(A);
    const left = { ...onPurpose, gone: ['one', 'two', idOf(A)] };
    expect(both()).toEqual({
      local: { ...freshLimits, [NOTES]: left },
      copy: { wallet: copyOf(null, ['two', 'one', idOf(A)]) },
    });
    expect(await opened()).toBeNull();
    const window = await newWindow();
    await window.create(B);
    expect(await opened()).toBe(idOf(B));
  });
  it('goes on when the copy can be neither emptied nor deleted, and the next start does it', async () => {
    start({ [ROOT]: A }, copyOf(A));
    database.before.set('put', failing).set('delete', failing);
    await (await worker()).remove(A);
    expect(both()).toEqual({ local: afterRemovalOf(A), copy: { wallet: copyOf(A) } });
    database.before.clear();
    expect(await opened()).toBeNull();
    expect(database.all()).toEqual({ wallet: copyOf(null, [idOf(A)]) });
  });
  it('deletes an unreadable copy when nothing in it may be another wallet', async () => {
    for (const copy of [unreadableCopy, withPiecesOfA, asTextOfA, turningOfA]) {
      start({ [ROOT]: A }, copy);
      await (await worker()).remove(A);
      expect(both()).toEqual({
        local: afterRemovalOf(A),
        copy: { wallet: copyOf(null, [idOf(A)]) },
      });
    }
  });
  it.each(withPiecesOfB)(
    'leaves a damaged copy with %s, also at the next start, and is refused without the note',
    async (_what, copy) => {
      start({ [ROOT]: A }, copy);
      await (await worker()).remove(A);
      expect(both()).toEqual({ local: afterRemovalOf(A), copy: { wallet: copy } });
      expect(await opened()).toBeNull();
      expect(database.all()).toEqual({ wallet: copy });

      start({ [ROOT]: A }, copy);
      browser.local.before.set('set', failing);
      const removal = (await worker()).remove(A);
      await expect(removal).rejects.toMatchObject({ refusal: 'silent' });
      expect(both()).toEqual({ local: { [ROOT]: A }, copy: { wallet: copy } });
    }
  );
  it.each(withPiecesOfB)(
    'that broke off is finished by a start, which leaves a damaged copy with %s',
    async (_what, copy) => {
      for (const root of [{ [ROOT]: A }, {}]) {
        start({ ...root, [NOTES]: begunA }, copy);
        expect(await opened()).toBeNull();
        expect(both()).toEqual({ local: afterRemovalOf(A), copy: { wallet: copy } });
      }
    }
  );
  it.each([
    ['unreadable, with another wallet in it', unreadableWithB],
    ['of a newer version', { version: 2 }],
    ['of another wallet that no list names', copyOf(B)],
  ])('goes on beside a copy that is %s, which stays', async (_is, copy) => {
    start({ [ROOT]: A }, copy);
    await (await worker()).remove(A);
    expect(both()).toEqual({ local: afterRemovalOf(A), copy: { wallet: copy } });
  });
  it('goes on beside a copy that is silent, which goes once it answers', async () => {
    start({ [ROOT]: A }, copyOf(A));
    database.before.set('get', failing);
    await (await worker()).remove(A);
    expect(browser.local.all()).toEqual(afterRemovalOf(A));
    expect(await opened()).toBeNull();
    database.before.clear();
    expect(await opened()).toBeNull();
    expect(database.all()).toEqual({ wallet: copyOf(null, [idOf(A)]) });
  });
  it('works for a state of a newer version', async () => {
    start({ [ROOT]: { ...A, _persist: { version: 4, rehydrated: true } } }, copyOf(A));
    await (await worker()).remove(A);
    expect(browser.local.all()).toEqual(afterRemovalOf(A));
  });
  it.each(unreadableNotes)(
    'is refused, and nothing changes, while neither the wallet nor the notes can be read: %j',
    async notes => {
      start({ [ROOT]: damaged, [NOTES]: notes }, copyOf(A));
      const before = both();
      const { removeDamaged } = await worker();
      await expect(removeDamaged()).rejects.toMatchObject({ refusal: 'unreadable' });
      expect(both()).toEqual(before);
    }
  );
  it('of a Ledger has no name on a list, and the wallet of the copy comes back after it', async () => {
    start({ [ROOT]: ledger }, copyOf(A));
    await (await worker()).remove(ledger);
    expect(both()).toEqual({ local: afterRemovalOf(), copy: { wallet: copyOf(A) } });
    expect(browser.local.writes.map(write => write[NOTES])).not.toContainEqual(
      expect.objectContaining({ begun: expect.any(String) })
    );
    expect(await opened()).toBe(idOf(A));
  });
  it('of a damaged wallet is refused when the copy answers now and can bring it back', async () => {
    start({ [ROOT]: damaged }, copyOf(A));
    const before = both();
    const removal = (await worker()).removeDamaged();
    await expect(removal).rejects.toMatchObject({ refusal: 'changed' });
    expect(both()).toEqual(before);
    expect(await opened()).toBe(idOf(A));
  });
  it.each([
    ['is silent', copyOf(A)],
    ['holds nothing', undefined],
  ])('of a damaged wallet needs no note beside a copy that %s', async (_is, copy) => {
    start({ [ROOT]: damaged }, copy);
    if (copy) database.before.set('get', failing);
    await (await worker()).removeDamaged();
    expect(browser.local.all()).toEqual(afterRemovalOf());
    expect(browser.local.writes).toHaveLength(2);
  });
  it('that breaks off while a window stays open shows none there once the wallet went', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const { page } = await newWindow();
    const { remove } = await worker();
    browser.local.before.set('get', () => {
      if (!(ROOT in browser.local.all())) return failing();
      return undefined;
    });
    await page.removeOwnWallet(() => remove(A));
    expect(page.ownWalletId()).toBeNull();
    expect(page.hasLostWallet()).toBe(false);
  });
});

describe('a removal of a wallet that can be read, beside notes that cannot', () => {
  const ledgers = { 'cat21:spend-ledger': 'spent' };
  const others = { 'cat21:agent-limits': 'of the wallet', logs: ['a line'], ...ledgers };

  it.each(unreadableNotes)('is done, and a new wallet can be made after it: %j', async notes => {
    start({ ...others, [ROOT]: A, [NOTES]: notes }, copyOf(A));
    await browser.session.put(unlockOf(A));
    await (await worker()).remove(A);
    expect(both()).toEqual({
      local: { ...ledgers, ...afterRemovalOf(A) },
      copy: { wallet: copyOf(null, [idOf(A)]) },
    });
    expect(browser.session.all()).toEqual({});
    expect(await opened()).toBeNull();
    await (await newWindow()).create(B);
    expect(await opened()).toBe(idOf(B));
  });
  it('keeps every name either list had, so none of those wallets comes back', async () => {
    start({ [ROOT]: A, [NOTES]: { gone: [1, 'one', '', idOf(B)] } }, copyOf(A, ['two', 'one']));
    await (await worker()).remove(A);
    const gone = ['one', idOf(B), 'two', idOf(A)];
    expect(both()).toEqual({
      local: { ...freshLimits, [NOTES]: { ...onPurpose, gone } },
      copy: { wallet: copyOf(null, ['two', 'one', idOf(B), idOf(A)]) },
    });
    database = browserDatabase({ wallet: copyOf(B) });
    vi.stubGlobal('indexedDB', database.indexedDB);
    expect(await opened()).toBeNull();
  });
  it.each([
    ['holds a wallet the unreadable notes name', [idOf(B), 1], copyOf(B)],
    ['holds the same words under an old password its own list names', 1, copyOf(A2, [idOf(A2)])],
    ['cannot be read, and nothing in it can be recognised', 1, unreadableCopy],
    ['is damaged, and all that can be recognised is of that wallet', 1, withPiecesOfA],
    ['is not there', 1, undefined],
  ])('goes on beside a copy that %s', async (_is, gone, copy) => {
    start({ [ROOT]: A, [NOTES]: { gone } }, copy);
    await (await worker()).remove(A);
    expect(nameOfStored()).toBeNull();
    expect(await opened()).toBeNull();
  });
  it.each<[string, unknown, readonly ('get' | 'put' | 'delete')[]]>([
    ['holds another wallet that no list names', copyOf(B), []],
    ['holds the same words under an old password that no list names', copyOf(A2), []],
    ['is unreadable, with another wallet in it', unreadableWithB, []],
    ...withPiecesOfB.map(([what, copy]): [string, unknown, []] => [
      `is damaged, with ${what}`,
      copy,
      [],
    ]),
    ['is of a newer version', { version: 2 }, []],
    ['is silent', copyOf(A), ['get']],
    ['can be neither emptied nor deleted', copyOf(A), ['put', 'delete']],
  ])('removes nothing beside a copy that %s', async (_is, copy, steps) => {
    for (const root of [A, ledger]) {
      start({ [ROOT]: root, [NOTES]: { gone: 1 } }, copy);
      for (const step of steps) database.before.set(step, failing);
      const before = both();
      const removal = (await worker()).remove(root);
      await expect(removal).rejects.toMatchObject({ refusal: 'silent' });
      expect(both()).toEqual(before);
    }
  });
  it('of a Ledger puts no name on the list', async () => {
    start({ [ROOT]: ledger, [NOTES]: { gone: 1 } }, copyOf(null, ['one']));
    await (await worker()).remove(ledger);
    expect(browser.local.all()).toEqual({
      ...freshLimits,
      [NOTES]: { ...onPurpose, gone: ['one'] },
    });
  });
  it('broken off after any write leaves the notes as they were, or a browser without a wallet', async () => {
    vi.useFakeTimers();
    try {
      const notes = { gone: ['one', 1] };
      const names = new Array<unknown>();
      for (let count = 0; ; count += 1) {
        start({ ...others, [ROOT]: A, [NOTES]: notes }, copyOf(A));
        const { remove } = await worker();
        const isBrokenOff = await isBrokenOffAfter(count, () => remove(A));
        const { local } = both();
        if (nameOfStored() !== null)
          expect(local).toEqual({ ...others, [ROOT]: A, [NOTES]: notes });
        else {
          expect(local[NOTES]).toEqual({ ...onPurpose, gone: ['one', idOf(A)] });
          expect(local).toMatchObject(freshLimits);
        }
        names.push(await opened());
        if (!isBrokenOff) break;
      }
      // The copy emptied, then the one write that has the new notes and no wallet.
      const stopped = 'StoredWalletError: unreadable';
      expect(names.slice(0, 3)).toEqual([stopped, stopped, null]);
      expect(names.slice(3).filter(name => name !== null)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
  it('leaves the wallet and the notes when that one write fails', async () => {
    const local = { ...others, [ROOT]: A, [NOTES]: { gone: 1 } };
    start(local, copyOf(A));
    browser.local.before.set('set', failing);
    const removal = (await worker()).remove(A);
    await expect(removal).rejects.toMatchObject({ refusal: 'unknown' });
    expect(browser.local.all()).toEqual(local);
  });
  it('lets no start remove it, and stores and signs nothing in an open window', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    await browser.local.put({ [NOTES]: { ...begunA, isEmptyOnPurpose: 1 } });
    await browser.session.put(unlockOf(A));
    const before = both();
    await workerStarts();
    await expect(window.store(A)).rejects.toMatchObject({ refusal: 'unreadable' });
    await expect(window.replace(B, false)).rejects.toMatchObject({ refusal: 'unreadable' });
    await expect(window.page.assertOwnWallet()).rejects.toMatchObject({ refusal: 'unreadable' });
    expect(await (await worker()).unlockedSession.get('encryptionKey')).toEqual({});
    expect(both()).toEqual(before);
  });
});

describe('two wallets, and the person removes the stored one', () => {
  it('leaves the other one in the copy, and the next start opens it locked, with the notice', async () => {
    start({ [ROOT]: A }, copyOf(B));
    await browser.session.put(unlockOf(A));
    await (await worker()).remove(A);
    expect(both()).toEqual({ local: afterRemovalOf(A), copy: { wallet: copyOf(B) } });
    expect(await workerStarts()).toMatchObject({ stop: null, hasComeBack: true });
    expect(await opened()).toBe(idOf(B));
    expect(browser.session.all()).toEqual({});
    // With its own password: the key and the salt are the ones of the copy.
    expect(copiedWalletOf(browser.local.all()[ROOT])).toEqual(copiedWalletOf(B));
    expect(database.all()?.wallet).toMatchObject({ wallet: copiedWalletOf(B) });
  });
  it('has the other one back also when the removal and the start after it are broken off', async () => {
    vi.useFakeTimers();
    try {
      for (let count = 0; ; count += 1) {
        start({ [ROOT]: A }, copyOf(B));
        const { remove } = await worker();
        const isBrokenOff = await isBrokenOffAfter(count, () => remove(A));
        await isBrokenOffAfter(count % 3, workerStarts);
        const name = await opened();
        // Before the first write nothing was confirmed as far as the next start knows.
        expect(name).toBe(count === 0 ? 'StoredWalletError: unreadable' : idOf(B));
        if (!isBrokenOff) break;
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it('leaves it in a copy that goes silent, from which it comes back once that answers', async () => {
    start({ [ROOT]: A }, copyOf(B));
    const { remove } = await worker();
    await remove(A);
    database.before.set('get', failing);
    expect(await opened()).toBeNull();
    expect(database.all()).toEqual({ wallet: copyOf(B) });
    const window = await newWindow();
    database.before.clear();
    await expect(window.create(C)).rejects.toMatchObject({ refusal: 'changed' });
    expect(await opened()).toBe(idOf(B));
  });
  it('puts it aside when a new wallet was made while the copy was silent, and deletes nothing', async () => {
    start({ [ROOT]: A }, copyOf(B));
    await (await worker()).remove(A);
    database.before.set('get', failing);
    await (await newWindow()).create(C);
    database.before.clear();
    expect(await opened()).toBe(idOf(C));
    expect(asides()).toEqual([{ fingerprints: ['e87a850b'], content: copyOf(B) }]);
  });
});

describe('a window that was open before a start elsewhere stopped', () => {
  it('stores and signs only for the wallet that is still stored, and changes no wallet', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    database = browserDatabase({ wallet: copyOf(B) });
    vi.stubGlobal('indexedDB', database.indexedDB);
    expect(await workerStarts()).toMatchObject({ stop: 'two-wallets' });
    const dark = walletRoot('A', 'dark');
    await window.store(dark);
    expect(await window.page.assertOwnWallet()).toEqual(dark);
    await expect(window.replace(C, false)).rejects.toMatchObject({ refusal: 'silent' });
    await expect(window.replace(A2, true)).rejects.toMatchObject({ refusal: 'silent' });
    expect(both()).toEqual({ local: { [ROOT]: dark }, copy: { wallet: copyOf(B) } });
  });
  it('stores and signs nothing more once the other wallet took its place', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    database = browserDatabase({ wallet: copyOf(B) });
    vi.stubGlobal('indexedDB', database.indexedDB);
    await (await worker()).remove(A);
    await workerStarts();
    const before = both();
    expect(nameOfStored()).toBe(idOf(B));
    const refused = { refusal: 'changed' };
    await expect(window.store(A)).rejects.toMatchObject(refused);
    await expect(window.replace(C, false)).rejects.toMatchObject(refused);
    await expect(window.remove()).rejects.toMatchObject(refused);
    await expect(window.page.assertOwnWallet()).rejects.toMatchObject(refused);
    expect(both()).toEqual(before);
  });
});

describe('a removal that is broken off', () => {
  const limits = { 'cat21:agent-limits': 'of the wallet', logs: ['a line'] };
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function brokenOffAfter(count: number, copy: unknown = copyOf(A)) {
    start({ ...limits, [ROOT]: A }, copy);
    await browser.session.put(unlockOf(A));
    const { remove } = await worker();
    expect(await isBrokenOffAfter(count, () => remove(A))).toBe(count < removalSteps.length);
  }

  it('before the note changes nothing', async () => {
    await brokenOffAfter(0);
    expect(both()).toEqual({ local: { ...limits, [ROOT]: A }, copy: { wallet: copyOf(A) } });
    expect(await opened()).toBe(idOf(A));
  });
  it('has these writes, in this order', async () => {
    const states = new Array<unknown>();
    for (const [index] of removalSteps.entries()) {
      await brokenOffAfter(index + 1);
      const { local, copy } = both();
      states.push({
        begun: local[NOTES],
        isCopied: copy?.wallet,
        hasLimits: local['cat21:agent-limits'] === limits['cat21:agent-limits'],
        isStored: ROOT in local,
        isUnlocked: 'encryptionKey' in browser.session.all(),
      });
    }
    const first = {
      begun: begunA,
      isCopied: copyOf(A),
      hasLimits: true,
      isStored: true,
      isUnlocked: true,
    };
    const emptied = { ...first, isCopied: copyOf(null) };
    const anew = { ...emptied, hasLimits: false };
    const deleted = { ...anew, isStored: false };
    const locked = { ...deleted, isUnlocked: false };
    const noted = { ...locked, begun: { ...onPurpose, gone: [idOf(A)] } };
    const listed = { ...noted, isCopied: copyOf(null, [idOf(A)]) };
    expect(states).toEqual([first, emptied, anew, deleted, locked, noted, listed]);
  });

  describe.each(removalSteps.map((step, index) => ({ step, count: index + 1 })))(
    'after: $step',
    ({ count }) => {
      it('is finished by the next start, with the limits and the unlock', async () => {
        await brokenOffAfter(count);
        await workerStarts();
        expect(both()).toEqual({
          local: afterRemovalOf(A),
          copy: { wallet: copyOf(null, [idOf(A)]) },
        });
        expect(browser.session.all()).toEqual({});
        expect(await opened()).toBeNull();
        await (await newWindow()).create(B);
        expect(await opened()).toBe(idOf(B));
      });
      it('is finished at the start after next, when the next one is broken off too', async () => {
        for (let next = 0; ; next += 1) {
          await brokenOffAfter(count);
          const isBrokenOff = await isBrokenOffAfter(next, workerStarts);
          expect(await opened()).toBeNull();
          expect(both()).toEqual({
            local: afterRemovalOf(A),
            copy: { wallet: copyOf(null, [idOf(A)]) },
          });
          if (!isBrokenOff) break;
        }
      });
      it('is finished beside a copy that is silent all the time, and no start stops', async () => {
        await brokenOffAfter(count);
        database.before.set('get', failing);
        expect(await opened()).toBeNull();
        expect(browser.local.all()).toEqual(afterRemovalOf(A));
        await (await newWindow()).create(B);
        expect(await opened()).toBe(idOf(B));
      });
      it('is finished by the write that stores a new wallet, which no start deletes', async () => {
        for (const next of [B, ledger]) {
          await brokenOffAfter(count);
          // A window without a wallet whose own start did not finish it.
          database.before.set('get', failing);
          browser.local.before.set('set', failing).set('remove', failing);
          const window = await newWindow();
          browser.local.before.clear();
          if (browser.local.all()[ROOT]) return;
          browser.local.writes.length = 0;
          if (next === B) await window.create(B);
          else await window.store(ledger);
          expect(browser.local.writes).toEqual([
            {
              ...(next === B && freshLimits),
              [ROOT]: next,
              // The copy gave no answer.
              [NOTES]: { ...nothingNoted, gone: [idOf(A)], isBesideUnknownCopy: true },
            },
          ]);
          database.before.clear();
          // Also when the copy still holds the removed one.
          database.put(copyOf(A));
          expect(await opened()).toBe(idOf(next));
          await workerStarts();
          expect(browser.local.all()[ROOT]).toEqual(next);
        }
      });
      it('leaves a window that still shows the wallet with nothing to store or sign', async () => {
        start({ [ROOT]: A }, copyOf(A));
        const window = await newWindow();
        const { remove } = await worker();
        await isBrokenOffAfter(count, () => remove(A));
        const before = both();
        const refused = { name: 'StoredWalletError' };
        await expect(window.page.assertOwnWallet()).rejects.toMatchObject(refused);
        await expect(window.store(walletRoot('A', 'dark'))).rejects.toMatchObject(refused);
        await expect(window.replace(B, false)).rejects.toMatchObject(refused);
        expect(both()).toEqual(before);
      });
    }
  );

  it('is finished by one start beside a copy of another wallet, which that start brings back', async () => {
    start({ [ROOT]: A, [NOTES]: begunA }, copyOf(B, ['two']));
    await workerStarts();
    expect(nameOfStored()).toBe(idOf(B));
    expect(browser.local.all()[NOTES]).toEqual({ ...nothingNoted, gone: ['two', idOf(A)] });
  });
  it('has its name on no list while the wallet is stored, also when a start finishes it', async () => {
    start({ [ROOT]: A, [NOTES]: begunA }, copyOf(A, ['two']));
    let notes: unknown;
    browser.local.before.set('remove', () => {
      notes = browser.local.all()[NOTES];
    });
    await workerStarts();
    expect(notes).toEqual({ ...begunA, gone: ['two'] });
    expect(browser.local.all()[NOTES]).toEqual({ ...onPurpose, gone: ['two', idOf(A)] });
  });

  it('leaves no wallet when either place falls back to any step after the first', async () => {
    const states = new Array<ReturnType<typeof both>>();
    for (let count = 0; count <= removalSteps.length; count += 1) {
      await brokenOffAfter(count);
      states.push(both());
    }
    for (const { local } of states.slice(1)) {
      for (const { copy } of states) {
        start(local, copy?.wallet);
        expect(await opened()).toBeNull();
        expect(await opened()).toBeNull();
      }
    }
  });
});

describe('a removal whose note cannot be stored', () => {
  function onlyLimits() {
    // The entry of the notes alone is refused.
    const isOfNotes = NOTES in (browser.local.writes.at(-1) ?? {});
    return isOfNotes ? failing() : undefined;
  }
  it.each([
    ['holds nothing', undefined],
    ['is emptied', copyOf(A)],
    ['is emptied, when it was unreadable', unreadableCopy],
  ])('is done once the copy surely %s, with the unlock ended first', async (_how, copy) => {
    start({ [ROOT]: A }, copy);
    browser.local.before.set('set', onlyLimits);
    let unlockAtDeletion: unknown;
    browser.local.before.set('remove', () => {
      unlockAtDeletion = browser.session.all();
    });
    await (await worker()).remove(A);
    expect(unlockAtDeletion).toEqual({});
    expect(browser.local.all()).toEqual(freshLimits);
    expect(database.all()?.wallet ?? copyOf(null)).toMatchObject({ wallet: null });
    browser.local.before.clear();
    expect(await opened()).toBeNull();
  });
  it('tries the limits again in the write after the deletion', async () => {
    start({ [ROOT]: A }, copyOf(A));
    browser.local.before.set('set', failing);
    browser.local.before.set('remove', () => void browser.local.before.delete('set'));
    await (await worker()).remove(A);
    expect(browser.local.all()).toEqual(afterRemovalOf(A));
    expect(browser.local.writes.at(-1)).toEqual(afterRemovalOf(A));
  });
  it.each([
    ['of another wallet that no list names', copyOf(B), []],
    ['of a newer version', { version: 2 }, []],
    ['that is silent', copyOf(A), ['get']],
    ['that stays full', copyOf(A), ['put', 'delete']],
  ] as const)('removes nothing beside a copy %s', async (_is, copy, steps) => {
    start({ [ROOT]: A }, copy);
    for (const step of steps) database.before.set(step, failing);
    browser.local.before.set('set', failing);
    const removal = (await worker()).remove(A);
    await expect(removal).rejects.toMatchObject({ refusal: 'silent' });
    expect(both()).toEqual({ local: { [ROOT]: A }, copy: { wallet: copy } });
  });
  it('broken off after each single write opens the wallet or offers to make one', async () => {
    vi.useFakeTimers();
    try {
      const names = new Array<unknown>();
      for (let count = 0; ; count += 1) {
        start({ [ROOT]: A }, copyOf(A));
        const { remove } = await worker();
        const { set } = browser.chromeStorage.local;
        browser.chromeStorage.local.set = items => (NOTES in items ? failing() : set(items));
        const isBrokenOff = await isBrokenOffAfter(count, () => remove(A));
        browser.chromeStorage.local.set = set;
        names.push(await opened());
        if (!isBrokenOff) break;
      }
      // The unlock ended, the copy emptied, the limits begun anew, the wallet deleted.
      expect(names).toEqual([idOf(A), idOf(A), idOf(A), idOf(A), null, null]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a start deletes nothing', () => {
  it.each([
    ['when another wallet is stored than the one the note names', { [ROOT]: B, [NOTES]: begunA }],
    [
      'when the same words were restored after a removal that was broken off',
      { [ROOT]: walletRoot('A, under another password'), [NOTES]: begunA },
    ],
    [
      'for a wallet that is only on the list',
      { [ROOT]: A, [NOTES]: { ...nothingNoted, gone: [idOf(A)] } },
    ],
    ['when the stored wallet cannot be read', { [ROOT]: 'no state', [NOTES]: begunA }],
    ['when the notes cannot be read', { [ROOT]: A, [NOTES]: { begun: idOf(A) } }],
  ])('%s', async (_when, local) => {
    start(local);
    await workerStarts();
    await opened();
    expect(browser.local.all()[ROOT]).toEqual(local[ROOT]);
  });
  it('when the storage does not answer', async () => {
    start({ [ROOT]: A, [NOTES]: begunA });
    browser.local.before.set('get', failing);
    await workerStarts();
    expect(browser.local.all()).toEqual({ [ROOT]: A, [NOTES]: begunA });
  });
  it('when the wallet changed between its look and its turn', async () => {
    start({ [ROOT]: A });
    const { page } = await newWindow();
    await browser.local.put({ [NOTES]: begunA });
    const answer = Promise.withResolvers<void>();
    const unlock = page.whileUnlocking(() => answer.promise);
    const starting = workerStarts();
    answer.resolve();
    await Promise.all([unlock, starting]);
    expect(browser.local.all()).toEqual({ [ROOT]: A, [NOTES]: nothingNoted });
  });
  it('when the step that deletes finds no removal that has begun for what is stored', async () => {
    for (const local of [
      { [ROOT]: B, [NOTES]: begunA },
      { [ROOT]: ledger, [NOTES]: begunA },
      { [ROOT]: damaged, [NOTES]: begunA },
      { [ROOT]: A },
      { [ROOT]: A, [NOTES]: 'no notes' },
      { logs: ['a line'] },
    ]) {
      start(local, copyOf(A));
      const before = both();
      vi.resetModules();
      const page = await import('./wallet-of-window');
      const { goesWithRemoval } = await import('./goes-with-wallet');
      const { besideStoredWallet } = await import('./beside-stored-wallet');
      const removal = page.startWithStored(turn =>
        turn.remove(goesWithRemoval, besideStoredWallet)
      );
      await expect(removal).rejects.toMatchObject({ refusal: 'changed' });
      expect(both()).toEqual(before);
    }
  });
  it('when the second of two new passwords was broken off and the storage falls back', async () => {
    vi.useFakeTimers();
    try {
      for (const [index] of changeSteps.entries()) {
        start({ [ROOT]: A }, copyOf(A));
        await (await newWindow()).replace(A2, true);
        const { local } = both();
        const window = await newWindow();
        await isBrokenOffAfter(index, () => window.replace(C, true));
        start(local, database.all()?.wallet);
        expect([idOf(A2), idOf(C)]).toContain(await opened());
        expect([idOf(A2), idOf(C)]).toContain(await opened());
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a copy that could not be deleted', () => {
  it.each([
    ['no wallet', undefined],
    ['a Ledger', ledger],
  ])('is tried again at every start beside %s, until it is gone', async (_name, root) => {
    start(
      { [NOTES]: { ...nothingNoted, gone: [idOf(A)] }, ...(root && { [ROOT]: root }) },
      copyOf(A)
    );
    for (const step of ['put', 'delete'] as const)
      database.before.set(step, () => Promise.reject(new Error('IO error')));
    expect(await opened()).toBe(walletIdOf(root));
    expect(database.all()).toEqual({ wallet: copyOf(A) });
    database.before.clear();
    expect(await opened()).toBe(walletIdOf(root));
    expect(database.all()).toEqual({ wallet: copyOf(null, [idOf(A)]) });
    expect(browser.local.all()[ROOT]).toEqual(root);
  });
  it('is tried again while another wallet is stored, whose own copy is never deleted', async () => {
    start({ [ROOT]: B, [NOTES]: { ...nothingNoted, gone: [idOf(A)] } }, copyOf(A));
    database.before.set('put', failing).set('delete', failing);
    expect(await opened()).toBe(idOf(B));
    expect(database.all()).toEqual({ wallet: copyOf(A) });
    database.before.clear();
    for (const _start of [1, 2]) {
      expect(await opened()).toBe(idOf(B));
      expect(database.all()).toEqual({ wallet: copyOf(B, [idOf(A)]) });
    }
  });
});

describe('a wallet that is gone', () => {
  it('does not come back when an old copy of it turns up again, which is emptied', async () => {
    start({ [ROOT]: A }, copyOf(A));
    await (await worker()).remove(A);
    database.put(copyOf(A));
    expect(await opened()).toBeNull();
    expect(both()).toEqual({
      local: afterRemovalOf(A),
      copy: { wallet: copyOf(null, [idOf(A)]) },
    });
  });
  it.each([
    ['another wallet took its place', B, false],
    ['it got a new password', A2, true],
  ])('does not come back when the storage falls back once %s', async (_, next, isSame) => {
    start({ [ROOT]: A }, copyOf(A));
    await (await newWindow()).replace(next, isSame);
    start({ [ROOT]: A }, database.all()?.wallet);
    expect(await opened()).toBe(idOf(next));
    expect(browser.local.all()[ROOT]).toMatchObject({ softwareKeys: next.softwareKeys });
  });
  it('can be restored with its words, and has a copy again, from which it comes back', async () => {
    start({ [ROOT]: A }, copyOf(A));
    await (await worker()).remove(A);
    await (await newWindow()).create(A2);
    expect(database.all()).toEqual({ wallet: copyOf(A2, [idOf(A)]) });
    start({}, database.all()?.wallet);
    expect(await opened()).toBe(idOf(A2));
  });
  it('restored with its words opens beside an old copy from before, which never comes back', async () => {
    start({ [ROOT]: A }, copyOf(A));
    await (await worker()).remove(A);
    const restored = walletRoot('A, under another password');
    await (await newWindow()).create(restored);
    // The same words and fingerprint, encrypted anew: another name, which no list has.
    expect(idOf(restored)).not.toBe(idOf(A));
    database.put(copyOf(A));
    expect(await opened()).toBe(idOf(restored));
    await workerStarts();
    expect(browser.local.all()[ROOT]).toEqual(restored);
    expect(browser.local.all()[NOTES]).toEqual({ ...nothingNoted, gone: [idOf(A)] });
    await (await worker()).remove(restored);
    database.put(copyOf(A));
    expect(await opened()).toBeNull();
  });
});

describe('a start that stops writes nothing in either place', () => {
  const aIsGone = { ...nothingNoted, gone: [idOf(A)] };
  const newerCopy = { version: 2 };
  const stops: [string, Record<string, unknown>, unknown, string][] = [
    ['what is stored cannot be read', { [ROOT]: 'no state' }, copyOf(B), 'unreadable'],
    ['the notes cannot be read', { [ROOT]: A, [NOTES]: { gone: 'A' } }, copyOf(B), 'unreadable'],
    [
      'the notes cannot be read, and no wallet is stored',
      { [NOTES]: { gone: 'A' } },
      copyOf(B),
      'unreadable',
    ],
    [
      'the stored wallet is damaged, and the copy holds none that may come back',
      { [ROOT]: damaged, [NOTES]: aIsGone },
      copyOf(A),
      'damaged',
    ],
    [
      'the stored wallet is damaged, and nobody knows the copy',
      { [ROOT]: damaged },
      newerCopy,
      'damaged-copy-not-known',
    ],
    ['two wallets, and no note says which one is left', { [ROOT]: A }, copyOf(B), 'two-wallets'],
    ['a Ledger, and a wallet no note names', { [ROOT]: ledger }, copyOf(A), 'two-wallets'],
    [
      'the stored wallet is gone, and the one after it is nowhere',
      { [ROOT]: A, [NOTES]: aIsGone },
      copyOf(null),
      'gone',
    ],
    [
      'the stored wallet is gone, and nobody knows the copy',
      { [ROOT]: A, [NOTES]: aIsGone },
      newerCopy,
      'gone-copy-not-known',
    ],
  ];

  it.each(stops)('%s', async (_name, local, copy, because) => {
    start(local, copy);
    const before = both();
    expect(await workerStarts()).toMatchObject({ stop: because });
    expect(browser.session.all()).toEqual({ encryptionKey: 'of the unlock' });
    expect(await opened()).toBe('StoredWalletError: unreadable');
    const { startOutcome } = await import('./start-outcome');
    expect(startOutcome()).toMatchObject({ stop: because });
    expect(both()).toEqual(before);
    expect(browser.local.writes).toEqual([]);
    expect(database.durabilities).toEqual([]);
  });

  it.each(unreadableNotes)(
    'the notes can no longer be read when the window opens the wallet: %j',
    async notes => {
      start({ [ROOT]: A }, copyOf(A));
      expect(await workerStarts()).toMatchObject({ stop: null });
      await browser.local.put({ [NOTES]: notes });
      const { openStoredWallet, ownWalletId } = await import('./wallet-of-window');
      await expect(openStoredWallet()).rejects.toMatchObject({ refusal: 'unreadable' });
      expect(ownWalletId()).toBeUndefined();
    }
  );

  it('the storage is silent, also when it answers later', async () => {
    vi.useFakeTimers();
    try {
      // The wallet of the copy would come back, were the answer in time.
      start({ [NOTES]: aIsGone }, copyOf(B));
      const before = both();
      const answer = Promise.withResolvers<void>();
      browser.local.before.set('get', () => answer.promise);
      const window = opened();
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await window).toBe('StoredWalletError: silent');
      answer.resolve();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(both()).toEqual(before);
    } finally {
      vi.useRealTimers();
    }
  });
});

// What a call that ends late leaves is up to the browser: tests/specs/cat21/second-copy.spec.ts.
describe('the lists', () => {
  it('of the local storage holds every name either had after a start', async () => {
    start({ [ROOT]: B, [NOTES]: { ...nothingNoted, gone: ['one'] } }, copyOf(B, ['two', 'one']));
    expect(await opened()).toBe(idOf(B));
    expect(browser.local.all()[NOTES]).toEqual({ ...nothingNoted, gone: ['one', 'two'] });
    browser.local.writes.length = 0;
    await workerStarts();
    expect(browser.local.writes).toEqual([]);
  });
  it('has the whole list in the local storage before the copy is emptied', async () => {
    start({}, copyOf(A, [idOf(A)]));
    browser.local.before.set('set', () => Promise.reject(new Error('IO error')));
    await workerStarts();
    expect(database.all()).toEqual({ wallet: copyOf(A, [idOf(A)]) });
  });
  it('hold every name either had after a start, a new password, another wallet, a removal', async () => {
    start({ [ROOT]: A, [NOTES]: { ...nothingNoted, gone: ['one'] } }, copyOf(A, ['two']));
    function expectBoth(names: string[]) {
      const { local, copy } = both();
      expect(local[NOTES]).toMatchObject({ gone: expect.arrayContaining(names) });
      expect(copy?.wallet).toMatchObject({ gone: expect.arrayContaining(names) });
    }
    const window = await newWindow();
    expectBoth(['one', 'two']);
    await window.replace(A2, true);
    expectBoth(['one', 'two', idOf(A)]);
    await window.replace(B, false);
    expectBoth(['one', 'two', idOf(A), idOf(A2)]);
    await window.remove();
    expectBoth(['one', 'two', idOf(A), idOf(A2), idOf(B)]);
  });
  it('is whole in the local storage before the copy is emptied for a change', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    database.put(copyOf(A, ['two']));
    let notes: unknown;
    database.before.set('put', () => {
      notes ??= browser.local.all()[NOTES];
    });
    await window.replace(A2, true);
    expect(notes).toEqual({ ...nothingNoted, gone: ['two'] });
  });
  it('is in the local storage when the database is gone, and goes into a new one', async () => {
    start({ [NOTES]: { ...onPurpose, gone: ['one'] } });
    expect(await opened()).toBeNull();
    expect(database.all()).toEqual({ wallet: copyOf(null, ['one']) });
    database.durabilities.length = 0;
    await workerStarts();
    expect(database.durabilities).toEqual([]);
  });
  it('that cannot be read stop the start in the local storage, and are put aside in the copy', async () => {
    start({ [ROOT]: A, [NOTES]: { ...nothingNoted, gone: 'no list' } }, copyOf(A));
    const before = both();
    expect(await opened()).toBe('StoredWalletError: unreadable');
    expect(both()).toEqual(before);

    const content = { ...copyOf(A), gone: 'no list' };
    start({ [ROOT]: A }, content);
    expect(await opened()).toBe(idOf(A));
    expect(asides()).toEqual([{ fingerprints: ['e87a850b'], content }]);
    expect(database.all()).toEqual({ wallet: copyOf(A) });
  });
});

describe.each(Object.entries(refusedChanges))('%s', (name, refusal) => {
  const isSame = name === 'a new password';
  const next = isSame ? A2 : B;
  const isRefused = { name: 'StoredWalletError', refusal: 'silent' };
  const refusedOnlyForAnother: [string, unknown, (() => void)?][] = [
    ['what a newer version wrote', { version: 2 }],
    ['nobody knows what', copyOf(A), () => database.before.set('get', failing)],
    [
      'the wallet, which cannot be taken out',
      copyOf(A),
      () => database.before.set('put', failing).set('delete', failing),
    ],
  ];

  it.each<[string, unknown, (() => void)?]>([
    ['another wallet no list names', copyOf(C)],
    ['what cannot be read', unreadableCopy],
    ['what cannot be read, with another wallet in it', { ...copyOf(C), gone: 'no list' }],
    ...(isSame ? [] : refusedOnlyForAnother),
  ])('is refused when the copy holds, directly before: %s', async (_, copy, fail) => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    database.put(copy);
    fail?.();
    const before = both();
    await expect(window.replace(next, isSame)).rejects.toMatchObject(isRefused);
    expect(both()).toEqual(before);
    expect(browser.local.writes).toEqual([]);
    // The window goes on with the wallet it has.
    await window.store(walletRoot('A', 'dark'));
    expect(nameOfStored()).toBe(idOf(A));
  });
  it('is refused when the list of the copy cannot be stored, and the copy stays', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    database.put(copyOf(A, ['two']));
    browser.local.before.set('set', failing);
    await expect(window.replace(next, isSame)).rejects.toMatchObject(isRefused);
    expect(both()).toEqual({ local: { [ROOT]: A }, copy: { wallet: copyOf(A, ['two']) } });
  });
  it(`says, when it is refused for the copy: ${refusal}`, async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    database.put(copyOf(C));
    const error: unknown = await window.replace(next, isSame).catch((error: unknown) => error);
    const { saveFailedText } = await import('@app/common/wallet-change-texts');
    const typed = { secretKey: 'words', replacedId: idOf(A), isSameWallet: isSame };
    expect(saveFailedText(error, typed)).toBe(refusal);
  });
  it('names the old one gone in the write that stores the new one, and in the copy after it', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    let copy: unknown;
    browser.local.before.set('set', () => {
      copy = database.all();
    });
    await window.replace(next, isSame);
    expect(browser.local.writes).toEqual([
      {
        ...(!isSame && freshLimits),
        [ROOT]: next,
        [NOTES]: { ...nothingNoted, gone: [idOf(A)] },
      },
    ]);
    expect(copy).toEqual({ wallet: copyOf(null) });
    expect(database.all()).toEqual({ wallet: copyOf(next, [idOf(A)]) });
  });
  it('makes the copy of the old one again when the new one surely was not stored', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    browser.local.before.set('set', failing);
    await expect(window.replace(next, isSame)).rejects.toMatchObject(isRefused);
    expect(both()).toEqual({ local: { [ROOT]: A }, copy: { wallet: copyOf(A) } });
  });
  it('is stored also when the new copy cannot be made, and the next start makes it', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    browser.local.before.set('set', () => void database.before.set('put', failing));
    await window.replace(next, isSame);
    expect(nameOfStored()).toBe(idOf(next));
    expect(database.all()).toEqual({ wallet: copyOf(null) });
    database.before.clear();
    browser.local.before.clear();
    expect(await opened()).toBe(idOf(next));
    expect(database.all()).toEqual({ wallet: copyOf(next, [idOf(A)]) });
  });

  describe('that is broken off', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    async function brokenOffAfter(count: number) {
      start({ [ROOT]: A }, copyOf(A));
      const window = await newWindow();
      // A name only the copy has, so that the lists are made even first.
      database.put(copyOf(A, ['two']));
      const isBrokenOff = await isBrokenOffAfter(count, () => window.replace(next, isSame));
      if (count < changeSteps.length) expect(isBrokenOff).toBe(true);
    }

    it('has these writes in this order, and no copy the old password opens beside the new wallet', async () => {
      const states = new Array<unknown>();
      for (const [index] of changeSteps.entries()) {
        await brokenOffAfter(index + 1);
        const { local, copy } = both();
        states.push([local[ROOT], local[NOTES], copy?.wallet]);
      }
      const even = { ...nothingNoted, gone: ['two'] };
      const listed = { ...nothingNoted, gone: ['two', idOf(A)] };
      expect(states).toEqual([
        [A, even, copyOf(A, ['two'])],
        [A, even, copyOf(null, ['two'])],
        [next, listed, copyOf(null, ['two'])],
        [next, listed, copyOf(next, ['two', idOf(A)])],
      ]);
    });
    it.each(changeSteps.map((step, index) => ({ ...step, count: index + 1 })))(
      'after "$step" opens the $opens wallet at the next start, which makes its copy',
      async ({ opens, count }) => {
        await brokenOffAfter(count);
        expect(await opened()).toBe(idOf(opens === 'old' ? A : next));
        const copy = opens === 'old' ? copyOf(A, ['two']) : copyOf(next, ['two', idOf(A)]);
        expect(database.all()).toEqual({ wallet: copy });
      }
    );
    it('opens one of the two also when one place falls back to another step', async () => {
      const states = new Array<ReturnType<typeof both>>();
      for (let count = 0; count <= changeSteps.length; count += 1) {
        await brokenOffAfter(count);
        states.push(both());
      }
      for (const { local } of states) {
        for (const { copy } of states) {
          start(local, copy?.wallet);
          const name = await opened();
          expect([idOf(A), idOf(next)]).toContain(name);
          expect(await opened()).toBe(name);
          expect(database.all()?.wallet).toMatchObject({
            wallet: copiedWalletOf(name === idOf(A) ? A : next),
          });
        }
      }
    });
  });

  it('comes back from the copy when the stored one is lost', async () => {
    start({ [ROOT]: A }, copyOf(A));
    await (await newWindow()).replace(next, isSame);
    start({}, database.all()?.wallet);
    expect(await opened()).toBe(idOf(next));
    expect(browser.local.all()[NOTES]).toEqual({ ...nothingNoted, gone: [idOf(A)] });
  });
});

describe('a new password for the words of the stored wallet, beside a copy nobody can bring up to date', () => {
  const stored = { [ROOT]: A2, [NOTES]: { ...nothingNoted, gone: [idOf(A)] } };
  /** The copy as the window found it is the one of A. After that it is `copy`, and `fail` runs. */
  async function openedBeside(copy: unknown, fail: () => void) {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    database.put(copy);
    fail();
    return window;
  }
  function silent() {
    database.before.set('get', failing);
  }

  it.each<[string, unknown, () => void]>([
    ['gives no answer', copyOf(A), silent],
    ['is of a newer version', { version: 2 }, () => undefined],
    [
      'cannot be emptied',
      copyOf(A),
      () => database.before.set('put', failing).set('delete', failing),
    ],
  ])(
    'is stored in one write, with the old name on the list and without a new note: the copy %s',
    async (_, copy, fail) => {
      const window = await openedBeside(copy, fail);
      await window.replace(A2, true);
      expect(browser.local.writes).toEqual([stored]);
      expect(database.all()).toEqual({ wallet: copy });
      expect(await opened()).toBe(idOf(A2));
      expect(both()).toEqual({ local: stored, copy: { wallet: copy } });
    }
  );
  it('leaves the old password nothing to open once the copy answers: it is written over', async () => {
    const window = await openedBeside(copyOf(A), silent);
    await window.replace(A2, true);
    database.before.clear();
    expect(await opened()).toBe(idOf(A2));
    expect(database.all()).toEqual({ wallet: copyOf(A2, [idOf(A)]) });
    expect(asides()).toEqual([]);
  });
  it('leaves a copy that answers right after it and cannot be read to the next start', async () => {
    const window = await openedBeside(unreadableCopy, silent);
    browser.local.before.set('set', () => database.before.clear());
    await window.replace(A2, true);
    expect(both()).toEqual({ local: stored, copy: { wallet: unreadableCopy } });
    expect(await opened()).toBe(idOf(A2));
    expect(asides()).toEqual([{ fingerprints: [], content: unreadableCopy }]);
    expect(database.all()).toEqual({ wallet: copyOf(A2, [idOf(A)]) });
  });
  it('stops later for another wallet the copy answers with, and both are still there', async () => {
    const window = await openedBeside(copyOf(B), silent);
    await window.replace(A2, true);
    database.before.clear();
    const before = both();
    expect(await workerStarts()).toMatchObject({ stop: 'two-wallets', walletId: idOf(A2) });
    expect(await opened()).toBe('StoredWalletError: unreadable');
    expect(both()).toEqual(before);
    expect(before).toEqual({ local: stored, copy: { wallet: copyOf(B) } });
    // "Remove wallet" on that page brings the other one back.
    await (await worker()).remove(A2);
    expect(await opened()).toBe(idOf(B));
  });
  it('leaves the old one with its password when the write breaks off or fails', async () => {
    const window = await openedBeside(copyOf(A), silent);
    browser.local.before.set('set', failing);
    await expect(window.replace(A2, true)).rejects.toMatchObject({ refusal: 'silent' });
    browser.local.before.clear();
    expect(both()).toEqual({ local: { [ROOT]: A }, copy: { wallet: copyOf(A) } });
    vi.useFakeTimers();
    try {
      const again = await openedBeside(copyOf(A), silent);
      expect(await isBrokenOffAfter(0, () => again.replace(A2, true))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    for (const isSilent of [true, false]) {
      if (isSilent) silent();
      else database.before.clear();
      expect(await opened()).toBe(idOf(A));
      expect(both()).toEqual({ local: { [ROOT]: A }, copy: { wallet: copyOf(A) } });
    }
  });
});

describe('the copy of the stored wallet', () => {
  it('is made at the next start when there is none, and by none for a Ledger', async () => {
    start({ [ROOT]: A });
    await workerStarts();
    expect(database.all()).toEqual({ wallet: copyOf(A) });
    expect(browser.local.all()).toEqual({ [ROOT]: A });
    start({ [ROOT]: ledger });
    await workerStarts();
    expect(database.all()).toEqual({});
  });
  it('is made with a new wallet, and gets every name its list misses at a start', async () => {
    start({ [NOTES]: onPurpose });
    await (await newWindow()).create(A);
    expect(database.all()).toEqual({ wallet: copyOf(A) });
    start({ [ROOT]: A, [NOTES]: { ...nothingNoted, gone: ['one'] } }, copyOf(A));
    await workerStarts();
    expect(database.all()).toEqual({ wallet: copyOf(A, ['one']) });
  });
  it('is not written over when it cannot be read any more once the new wallet is stored', async () => {
    start({ [NOTES]: onPurpose });
    const window = await newWindow();
    browser.local.before.set('set', () => database.put(unreadableWithB));
    await window.create(A);
    expect(database.all()).toEqual({ wallet: unreadableWithB });
    browser.local.before.clear();
    expect(await opened()).toBe(idOf(A));
    expect(asides()).toEqual([{ fingerprints: ['e87a850b'], content: unreadableWithB }]);
  });
});

describe('a wallet that comes back from its copy', () => {
  const rest = { 'cat21:spend-ledger': { sats: 900 }, logs: ['a line'] };

  it('is stored under the same name in one write, with the lists and with agent mode off', async () => {
    start({ ...rest, [NOTES]: { ...nothingNoted, gone: ['one'] } }, copyOf(A, ['two']));
    expect(await opened()).toBe(idOf(A));
    expect(browser.local.writes).toHaveLength(1);
    const { [ROOT]: root, ...others } = browser.local.writes[0];
    expect(root).toMatchObject({ softwareKeys: A.softwareKeys });
    expect(others).toEqual({
      ...freshLimits,
      logs: null,
      [NOTES]: { ...nothingNoted, gone: ['one', 'two'] },
      [CAME_BACK]: true,
    });
    expect(browser.local.all()['cat21:spend-ledger']).toEqual({ sats: 900 });
    expect(database.all()).toEqual({ wallet: copyOf(A, ['two']) });
  });
  it('takes the place of a stored one that is gone', async () => {
    start({ [ROOT]: A }, copyOf(B, [idOf(A)]));
    expect(await opened()).toBe(idOf(B));
    expect(browser.local.all()[NOTES]).toEqual({ ...nothingNoted, gone: [idOf(A)] });
  });
  it('leaves the window stopped for a stored one that is gone while that write fails', async () => {
    start({ [ROOT]: A }, copyOf(B, [idOf(A)]));
    browser.local.before.set('set', failing);
    const before = both();
    expect(await workerStarts()).toMatchObject({ stop: 'gone', walletId: idOf(A) });
    expect(await opened()).toBe('StoredWalletError: unreadable');
    expect(both()).toEqual(before);
  });
  it('is said by every start until the person closed the notice, and not after that', async () => {
    start({}, copyOf(A));
    const cameBack = { ...nothingToSay, walletId: idOf(A), hasComeBack: true };
    expect(await workerStarts()).toEqual(cameBack);
    expect(await workerStarts()).toEqual(cameBack);
    vi.resetModules();
    await (await import('./start-stored-wallet')).forgetThatItCameBack();
    expect(await workerStarts()).toEqual({ ...cameBack, hasComeBack: false });
  });
  it('takes that notice along when it goes, and leaves it with a new password', async () => {
    start({ [ROOT]: A, [CAME_BACK]: true }, copyOf(A));
    await (await newWindow()).replace(A2, true);
    expect(browser.local.all()[CAME_BACK]).toBe(true);
    await (await newWindow()).replace(B, false);
    expect(browser.local.all()[CAME_BACK] ?? null).toBeNull();
    start({ [ROOT]: A, [CAME_BACK]: true }, copyOf(A));
    await (await worker()).remove(A);
    expect(browser.local.all()).toEqual(afterRemovalOf(A));
  });
  it('stays in the copy when that write fails, and the next start tries again', async () => {
    start({}, copyOf(A));
    browser.local.before.set('set', () => Promise.reject(new Error('IO error')));
    expect(await opened()).toBeNull();
    expect(both()).toEqual({ local: {}, copy: { wallet: copyOf(A) } });
    browser.local.before.clear();
    expect(await opened()).toBe(idOf(A));
  });
  it('is there whole, with agent mode off, after a start that is broken off at any step', async () => {
    vi.useFakeTimers();
    try {
      for (let count = 0, isBrokenOff = true; isBrokenOff; count += 1) {
        start({ ...rest, 'cat21:agent-limits': 'of another one' }, copyOf(A));
        isBrokenOff = await isBrokenOffAfter(count, workerStarts);
        expect(await opened()).toBe(idOf(A));
        expect(browser.local.all()).toMatchObject(freshLimits);
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it('has agent mode off also after the next starts', async () => {
    start({ 'cat21:agent-limits': 'of another one' }, copyOf(A));
    for (const _time of [1, 2, 3]) await workerStarts();
    expect(browser.local.all()).toMatchObject(freshLimits);
  });
  it('comes back without the Ledger a state held beside it', async () => {
    const entities = { ...A.wallets.entities, ...ledger.wallets.entities };
    start({}, copyOf({ ...A, wallets: { ids: Object.keys(entities), entities } }));
    expect(await opened()).toBe(idOf(A));
    expect(browser.local.all()[ROOT]).toMatchObject({ wallets: { ids: A.wallets.ids } });
  });
  it('is locked: the old unlock is gone before it is stored, or it is not stored', async () => {
    start({}, copyOf(A));
    browser.session.before.set('remove', () => Promise.reject(new Error('IO error')));
    expect(await opened()).toBeNull();
    expect(browser.local.writes).toEqual([]);
    browser.session.before.clear();
    browser.local.before.set('set', () =>
      expect(browser.session.all()).not.toHaveProperty('encryptionKey')
    );
    expect(await opened()).toBe(idOf(A));
  });
  it('leaves nothing of the wallet it takes the place of but the spend ledger', async () => {
    start({ ...rest, 'cat21:of-a': 1, [ROOT]: A }, copyOf(B, [idOf(A)]));
    expect(await opened()).toBe(idOf(B));
    const { [ROOT]: _root, ...others } = browser.local.all();
    const left = Object.entries(others).filter(([, entry]) => entry !== null);
    expect(Object.fromEntries(left)).toEqual({
      'cat21:spend-ledger': { sats: 900 },
      ...freshLimits,
      [NOTES]: { ...nothingNoted, gone: [idOf(A)] },
      [CAME_BACK]: true,
    });
  });
  it('comes back once when a window and the service worker start together', async () => {
    start({}, copyOf(A));
    const [name] = await Promise.all([opened(), workerStarts()]);
    expect(name).toBe(idOf(A));
    expect(browser.local.writes).toHaveLength(1);
  });
  it('is not written over by a new wallet that a window without one stores meanwhile', async () => {
    start({ [NOTES]: onPurpose }, copyOf(A));
    database.before.set('get', failing);
    const window = await newWindow();
    database.before.clear();
    await workerStarts();
    await expect(window.create(B)).rejects.toMatchObject({ refusal: 'changed' });
    expect(nameOfStored()).toBe(idOf(A));
  });
});

describe('a damaged stored wallet', () => {
  it('is put aside in the write that brings the other one back, byte for byte', async () => {
    start({ [ROOT]: damaged }, copyOf(A));
    expect(await opened()).toBe(idOf(A));
    expect(browser.local.writes).toHaveLength(1);
    expect(asides()).toEqual([{ fingerprints: ['x'], content: damaged }]);
  });
  it('stays, and nothing comes back, when it cannot be put aside', async () => {
    start({ [ROOT]: damaged }, copyOf(A));
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    const before = both();
    expect(await opened()).toBe('StoredWalletError: unreadable');
    expect(both()).toEqual(before);
  });
  it('is put aside beside what is there already from an earlier time', async () => {
    start({ [ROOT]: damaged, 'cat21:put-aside:1': 'earlier' }, copyOf(A));
    expect(await opened()).toBe(idOf(A));
    expect(asides()).toEqual(['earlier', { fingerprints: ['x'], content: damaged }]);
  });
  it('is not one of a newer version', async () => {
    start({ [ROOT]: { ...damaged, _persist: { version: 4, rehydrated: true } } }, copyOf(A));
    const before = both();
    expect(await opened()).toBe('StoredWalletError: unreadable');
    expect(both()).toEqual(before);
  });
  it.todo('is not one whose migration to the layout of today fails, which stops the start');
  it.todo('is not one that was not read in time, which stops the start');
});

describe('notes of a later version', () => {
  it('that keep the fields of today are read, whatever else is in them', async () => {
    start({ [ROOT]: A, [NOTES]: { ...begunA, more: 'of later' } }, copyOf(A));
    expect(await opened()).toBeNull();
    expect(browser.local.all()).toEqual(afterRemovalOf(A));
  });
});

describe('no wallet, on purpose', () => {
  async function install() {
    vi.resetModules();
    await (await import('./start-stored-wallet')).noteInstallation();
  }
  it('is noted when the extension is installed and nothing is stored', async () => {
    start();
    await install();
    expect(browser.local.all()).toEqual({ [NOTES]: onPurpose });
    await workerStarts();
    expect(browser.local.all()).toEqual({ [NOTES]: onPurpose });
  });
  it('is not noted beside a wallet or beside other notes', async () => {
    for (const local of [{ [ROOT]: A }, { [NOTES]: { ...nothingNoted, gone: ['one'] } }]) {
      start(local);
      await install();
      expect(browser.local.all()).toEqual(local);
    }
  });
  it.each([
    ['made', A],
    ['connected on a Ledger', ledger],
  ])('is gone in the write that stores a wallet: %s', async (_how, root) => {
    start({ [NOTES]: onPurpose });
    const page = await newWindow();
    if (root === A) await page.create(root);
    else await page.store(ledger);
    expect(browser.local.writes).toEqual([
      { ...(root === A && freshLimits), [ROOT]: root, [NOTES]: nothingNoted },
    ]);
  });
  it('lets a wallet be made, unlocked, removed and restored while the database never works', async () => {
    start({ [NOTES]: onPurpose });
    database.before.set('open', failing);
    for (const root of [A, B]) {
      const window = await newWindow();
      await window.create(root);
      await window.page.whileUnlocking(() => browser.session.put(unlockOf(root)));
      expect(await opened()).toBe(idOf(root));
      await window.remove();
      expect(browser.session.all()).toEqual({});
      expect(await opened()).toBeNull();
    }
    expect(browser.local.all()).toEqual(afterRemovalOf(A, B));
  });
  it('does not hold back a wallet that a copy holds once it can be read', async () => {
    start({ [NOTES]: onPurpose }, copyOf(A));
    database.before.set('get', () => Promise.reject(new Error('IO error')));
    expect(await opened()).toBeNull();
    database.before.clear();
    expect(await opened()).toBe(idOf(A));
    expect(browser.local.all()[NOTES]).toEqual(nothingNoted);
  });
  it('refuses to make a wallet when the copy answers now and holds one no list names', async () => {
    start({ [NOTES]: onPurpose }, copyOf(A));
    database.before.set('get', failing);
    const window = await newWindow();
    database.before.clear();
    const before = both();
    await expect(window.create(B)).rejects.toMatchObject({ refusal: 'changed' });
    expect(both()).toEqual(before);
    expect(await opened()).toBe(idOf(A));
  });
});

describe('no wallet, nothing says why, and the copy gives no answer', () => {
  it('stops, and makes a wallet only once the person ticked that they need none from here', async () => {
    start({}, { version: 2 });
    vi.resetModules();
    const { storage } = await import('./storage-driver');
    const answered = vi.fn();
    const read = storage.getItem().then(answered);
    const { goOnWithoutWallet, startOutcome } = await import('./start-outcome');
    await vi.waitFor(() => expect(startOutcome().stop).toBe('copy-not-known'));
    await new Promise(resolve => setImmediate(resolve));
    expect(answered).not.toHaveBeenCalled();
    goOnWithoutWallet();
    await read;
    expect(startOutcome().stop).toBeNull();
    await (await newWindow({ isTicked: true })).create(A);
    expect(nameOfStored()).toBe(idOf(A));
  });
  it('stores nothing with the tick, so the next start asks again', async () => {
    start({}, { version: 2 });
    await newWindow({ isTicked: true });
    expect(browser.local.writes).toEqual([]);
    expect(both()).toEqual({ local: {}, copy: { wallet: { version: 2 } } });
    expect(await workerStarts()).toMatchObject({ stop: 'copy-not-known' });
  });
  it('stores the wallet with the note of an unknown copy', async () => {
    start({}, unreadableWithB);
    await (await newWindow({ isTicked: true })).create(A);
    expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: A, [NOTES]: besideUnknown });
    expect(database.all()).toEqual({ wallet: unreadableWithB });
  });
  it('refuses to make one when the copy answers now and holds one no list names', async () => {
    start({}, copyOf(A));
    database.before.set('get', failing);
    const window = await newWindow({ isTicked: true });
    database.before.clear();
    const before = both();
    await expect(window.create(B)).rejects.toMatchObject({ refusal: 'changed' });
    expect(both()).toEqual(before);
  });
  it('has the wallet of a copy that answers later put aside, and never deletes it', async () => {
    start({}, copyOf(B));
    database.before.set('get', failing);
    await (await newWindow({ isTicked: true })).create(A);
    database.before.clear();
    for (const _time of [1, 2]) {
      expect(await opened()).toBe(idOf(A));
      expect(asides()).toEqual([{ fingerprints: ['e87a850b'], content: copyOf(B) }]);
    }
    expect(database.all()).toEqual({ wallet: copyOf(A) });
  });
  it('lets a wallet be made, unlocked, removed and restored when no answer ever comes', async () => {
    start();
    database.before.set('open', failing);
    // Its removal is on purpose, so nobody ticks for the next one.
    for (const [root, isTicked] of [
      [A, true],
      [A2, false],
    ] as const) {
      const window = await newWindow({ isTicked });
      await window.create(root);
      await window.page.whileUnlocking(() => browser.session.put(unlockOf(root)));
      expect(await opened()).toBe(idOf(root));
      await window.remove();
      expect(browser.session.all()).toEqual({});
    }
    expect(browser.local.all()).toEqual(afterRemovalOf(A, A2));
  });
  it('takes a new password for that wallet, and another wallet is still put aside', async () => {
    start({}, copyOf(B));
    database.before.set('open', failing);
    const window = await newWindow({ isTicked: true });
    await window.create(A);
    await window.replace(A2, true);
    expect(browser.local.all()).toMatchObject({
      [ROOT]: A2,
      [NOTES]: { ...besideUnknown, gone: [idOf(A)] },
    });
    expect(await opened()).toBe(idOf(A2));
    database.before.clear();
    expect(await opened()).toBe(idOf(A2));
    expect(asides()).toEqual([{ fingerprints: ['e87a850b'], content: copyOf(B) }]);
    expect(database.all()).toEqual({ wallet: copyOf(A2, [idOf(A)]) });
  });
  it('has a way for a person with the words and no password: remove it, then restore it', async () => {
    start({ [ROOT]: A }, copyOf(A));
    database.before.set('open', failing);
    // "Sign out" on the page of the password asks for none.
    await (await newWindow()).remove();
    expect(await opened()).toBeNull();
    await (await newWindow()).create(A2);
    expect(await opened()).toBe(idOf(A2));
    // Also once the database works again: the wallet under the old password is written over.
    database.before.clear();
    expect(await opened()).toBe(idOf(A2));
    expect(database.all()).toEqual({ wallet: copyOf(A2, [idOf(A)]) });
    expect(asides()).toEqual([]);
  });
});

describe('a wallet that was stored while nobody could read the copy', () => {
  it.each([
    ['silent', copyOf(B), true],
    ['of a newer version', { version: 2 }, false],
    ['not to be read', unreadableWithB, false],
  ])('is noted as such in the write that stores it: the copy is %s', async (_, copy, isSilent) => {
    for (const root of [A, ledger]) {
      start({ [NOTES]: onPurpose }, copyOf(null));
      const window = await newWindow();
      database.put(copy);
      if (isSilent) database.before.set('get', failing);
      if (root === A) await window.create(A);
      else await window.store(ledger);
      expect(browser.local.writes).toEqual([
        { ...(root === A && freshLimits), [ROOT]: root, [NOTES]: besideUnknown },
      ]);
      expect(database.all()).toEqual({ wallet: copy });
    }
  });
  it('is not noted when the copy could be read and holds one that is gone', async () => {
    start({ [NOTES]: { ...onPurpose, gone: [idOf(A)] } }, copyOf(null));
    const window = await newWindow();
    database.put(copyOf(A));
    await window.create(B);
    expect(browser.local.all()[NOTES]).toEqual({ ...nothingNoted, gone: [idOf(A)] });
    expect(database.all()).toEqual({ wallet: copyOf(B, [idOf(A)]) });
  });
  it('is refused when nothing says that no wallet is stored on purpose', async () => {
    for (const copy of [undefined, unreadableCopy, { version: 2 }]) {
      start();
      const window = await newWindow();
      if (copy) database.put(copy);
      else database.before.set('get', failing);
      const before = both();
      await expect(window.create(A)).rejects.toMatchObject({ refusal: 'silent' });
      await expect(window.store(ledger)).rejects.toMatchObject({ refusal: 'silent' });
      expect(both()).toEqual(before);
    }
  });
  it('opens when the copy answers with another wallet, which is put aside once, before its own copy', async () => {
    start({ [ROOT]: A, [NOTES]: besideUnknown }, copyOf(B));
    const kept = { fingerprints: ['e87a850b'], content: copyOf(B) };
    let before: unknown;
    database.before.set('put', () => {
      before = asides();
    });
    for (const _start of [1, 2]) {
      expect(await opened()).toBe(idOf(A));
      expect(before).toEqual([kept]);
      expect(asides()).toEqual([kept]);
      expect(browser.local.all()[NOTES]).toEqual(nothingNoted);
      expect(database.all()).toEqual({ wallet: copyOf(A) });
    }
  });
  it.each([
    ['a wallet', A],
    ['a Ledger', ledger],
  ])(
    'opens %s, and keeps the copy and the note, when that wallet cannot be put aside',
    async (_, root) => {
      start({ [ROOT]: root, [NOTES]: besideUnknown }, copyOf(B));
      browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
      const before = both();
      expect(await opened()).toBe(idOf(root));
      expect(both()).toEqual(before);
    }
  );
  it('is on a Ledger: the other wallet is put aside, and the copy is empty after that', async () => {
    start({ [ROOT]: ledger, [NOTES]: besideUnknown }, copyOf(B));
    expect(await opened()).toBe(idOf(ledger));
    expect(asides()).toEqual([{ fingerprints: ['e87a850b'], content: copyOf(B) }]);
    expect(browser.local.all()[NOTES]).toEqual(nothingNoted);
    expect(database.all()).toEqual({ wallet: copyOf(null) });
  });
  it('does not open when a list names it, whatever this note says', async () => {
    start({ [ROOT]: A, [NOTES]: { ...besideUnknown, gone: [idOf(A)] } }, copyOf(B));
    expect(await opened()).toBe(idOf(B));
  });
  it('loses the note as soon as its own copy was read back, and not before', async () => {
    start({ [ROOT]: A, [NOTES]: besideUnknown });
    database.before.set('put', failing);
    expect(await opened()).toBe(idOf(A));
    expect(browser.local.all()[NOTES]).toEqual(besideUnknown);
    database.before.clear();
    expect(await opened()).toBe(idOf(A));
    expect(browser.local.all()[NOTES]).toEqual(nothingNoted);
    expect(database.all()).toEqual({ wallet: copyOf(A) });
  });
  it('stops beside another wallet once that note is gone', async () => {
    start({ [ROOT]: A, [NOTES]: besideUnknown });
    await workerStarts();
    database.put(copyOf(B));
    const before = both();
    await workerStarts();
    expect(both()).toEqual(before);
  });
  it('has no note left after a removal', async () => {
    start({ [ROOT]: A, [NOTES]: besideUnknown });
    database.before.set('get', failing);
    await (await worker()).remove(A);
    expect(browser.local.all()).toEqual(afterRemovalOf(A));
  });
});

describe('a copy that cannot be read', () => {
  it.each([
    ['nothing', unreadableCopy, []],
    ['another wallet', unreadableWithB, ['e87a850b']],
    ['no record', 'no record', []],
  ])(
    'with %s to read in it is put aside, and then a new one is made',
    async (_, content, fingerprints) => {
      start({ [ROOT]: A }, content);
      expect(await opened()).toBe(idOf(A));
      expect(asides()).toEqual([{ fingerprints, content }]);
      expect(database.all()).toEqual({ wallet: copyOf(A) });
    }
  );
  it('gives way to a new one once it is put aside, also when nothing more can be stored', async () => {
    start({ [ROOT]: A }, unreadableCopy);
    database.before.set('put', failing);
    expect(await opened()).toBe(idOf(A));
    const before = browser.local.all();
    expect(asides()).toEqual([{ fingerprints: [], content: unreadableCopy }]);
    expect(database.all()).toEqual({ wallet: unreadableCopy });
    database.before.clear();
    browser.local.before.set('set', failing);
    expect(await opened()).toBe(idOf(A));
    expect(both()).toEqual({ local: before, copy: { wallet: copyOf(A) } });
  });
  it('stays, and the wallet opens, when it cannot be put aside whole', async () => {
    start({ [ROOT]: A }, unreadableWithB);
    const { local } = browser.chromeStorage;
    const { set } = local;
    // The browser says that it stored the entry, and it is not what was given to it.
    local.set = async items => {
      const [name] = Object.keys(items);
      await set({ [name]: { fingerprints: [], content: 'less' } });
    };
    expect(await opened()).toBe(idOf(A));
    expect(database.all()).toEqual({ wallet: unreadableWithB });
  });
  it('stays as it is when it is silent or of a newer version, and the wallet opens', async () => {
    for (const copy of [copyOf(B), { version: 2 }]) {
      start({ [ROOT]: A, [NOTES]: besideUnknown }, copy);
      if (copy.version === 1) database.before.set('get', failing);
      const before = both();
      expect(await opened()).toBe(idOf(A));
      expect(both()).toEqual(before);
    }
  });
});

describe('a copy whose wallet and list can be read, with a key of another wallet beside them', () => {
  const rest = { encryptedSecretKey: 'C' };
  const withB = { ...copyOf(B, ['one']), rest };
  const aside = { fingerprints: ['e87a850b'], content: withB };
  const goneA = { ...nothingNoted, gone: [idOf(A)] };
  /** What is stored, the names on both lists after that, and what else is put aside. */
  const places: [string, Record<string, unknown>, string[], unknown[]][] = [
    ['lost', {}, ['one'], []],
    ['deleted on purpose', { [NOTES]: { ...goneA, isEmptyOnPurpose: true } }, [idOf(A), 'one'], []],
    ['damaged', { [ROOT]: damaged }, ['one'], [{ fingerprints: ['x'], content: damaged }]],
    ['gone', { [ROOT]: A, [NOTES]: goneA }, [idOf(A), 'one'], []],
    ['being removed', { [ROOT]: A, [NOTES]: begunA }, ['one', idOf(A)], []],
    ['removed, and not to the end', { [NOTES]: begunA }, ['one', idOf(A)], []],
  ];
  function expectB(gone: string[], more: unknown[]) {
    expect(nameOfStored()).toBe(idOf(B));
    expect(browser.local.all()).toMatchObject({
      ...freshLimits,
      // A start that was broken off can have written them in another order.
      [NOTES]: { ...nothingNoted, gone: expect.arrayContaining(gone) },
    });
    expect(readNotes(browser.local.all()[NOTES])?.gone).toHaveLength(gone.length);
    expect(asides()).toEqual(expect.arrayContaining([aside, ...more]));
    expect(asides()).toHaveLength(1 + more.length);
  }
  it.each(places)(
    'gives its wallet back when the stored one is %s, once all of the copy is put aside',
    async (_is, local, gone, more) => {
      start(local, withB);
      const outcome = await workerStarts();
      expect(outcome).toMatchObject({ stop: null, walletId: idOf(B), hasComeBack: true });
      expectB(gone, more);
      const { wallet } = database.all();
      expect(wallet).toEqual({ ...copyOf(B), gone: expect.arrayContaining(gone) });
      // The next start opens it, and puts nothing aside again.
      const after = both();
      const writes = browser.local.writes.length;
      expect(await opened()).toBe(idOf(B));
      expect(both()).toEqual(after);
      expect(browser.local.writes).toHaveLength(writes);
    }
  );
  it.each(places)(
    'gives it back, put aside once, when a start for one that is %s is broken off at any step',
    async (_is, local, gone, more) => {
      vi.useFakeTimers();
      try {
        for (let count = 0, isBrokenOff = true; isBrokenOff; count += 1) {
          start(local, withB);
          isBrokenOff = await isBrokenOffAfter(count, workerStarts);
          expect(await opened()).toBe(idOf(B));
          expectB(gone, more);
        }
      } finally {
        vi.useRealTimers();
      }
    }
  );
  it.each([
    ['lost', {}, 'copy-not-known'],
    ['damaged', { [ROOT]: damaged }, 'damaged-copy-not-known'],
    ['gone', { [ROOT]: A, [NOTES]: goneA }, 'gone-copy-not-known'],
  ])(
    'stays, and so does what is stored, when it cannot be put aside: %s',
    async (_is, local, stop) => {
      start(local, withB);
      browser.local.before.set('set', failing);
      const before = both();
      expect(await workerStarts()).toMatchObject({ stop });
      expect(both()).toEqual(before);
      browser.local.before.clear();
      expect(await opened()).toBe(idOf(B));
    }
  );
  it('stays after a removal that a start finishes, when it cannot be put aside then', async () => {
    start({ [NOTES]: begunA }, withB);
    let isRemoved = false;
    browser.local.before.set('set', () => {
      if (isRemoved) return failing();
      isRemoved = true;
      return undefined;
    });
    expect(await opened()).toBeNull();
    expect(database.all()).toEqual({ wallet: withB });
    browser.local.before.clear();
    expect(await opened()).toBe(idOf(B));
    expect(asides()).toEqual([aside]);
  });
  it('keeps a wallet shut that its list names, whether it holds that one, another or none', async () => {
    for (const [copy, stop] of [
      [{ ...copyOf(A, [idOf(A)]), rest }, 'gone-copy-not-known'],
      [{ ...copyOf(null, [idOf(A)]), rest }, 'gone-copy-not-known'],
    ]) {
      start({ [ROOT]: A }, copy);
      const before = both();
      expect(await workerStarts()).toMatchObject({ stop, walletId: idOf(A) });
      expect(await opened()).toBe('StoredWalletError: unreadable');
      expect(both()).toEqual(before);
    }
    start({ [ROOT]: A }, { ...copyOf(B, [idOf(A)]), rest });
    expect(await opened()).toBe(idOf(B));
  });
  it('does not give back a wallet that a note names, and stays', async () => {
    start({ [NOTES]: { ...onPurpose, gone: [idOf(B)] } }, withB);
    expect(await opened()).toBeNull();
    expect(asides()).toEqual([]);
    expect(database.all()).toEqual({ wallet: withB });
  });
  it('is put aside beside a wallet that opens, whose notes take over its list', async () => {
    start({ [ROOT]: A }, withB);
    expect(await opened()).toBe(idOf(A));
    expect(asides()).toEqual([aside]);
    expect(browser.local.all()[NOTES]).toEqual({ ...nothingNoted, gone: ['one'] });
    expect(database.all()).toEqual({ wallet: copyOf(A, ['one']) });
  });
  describe('and all that is beside them is of the stored wallet', () => {
    const withOwnKey = { ...copyOf(null, ['one']), rest: { encryptedSecretKey: 'A' } };
    it('goes with a removal, and both lists have its names', async () => {
      start({ [ROOT]: A }, withOwnKey);
      await (await worker()).remove(A);
      expect(browser.local.all()[NOTES]).toEqual({ ...onPurpose, gone: ['one', idOf(A)] });
      expect(database.all()).toEqual({ wallet: copyOf(null, ['one', idOf(A)]) });
    });
    it('goes with a removal beside notes nobody can read, and both lists have its names', async () => {
      start({ [ROOT]: A, [NOTES]: 'no notes' }, withOwnKey);
      await (await worker()).remove(A);
      expect(browser.local.all()[NOTES]).toEqual({ ...onPurpose, gone: ['one', idOf(A)] });
      expect(database.all()).toEqual({ wallet: copyOf(null, ['one', idOf(A)]) });
    });
  });
  it('gives its list to a wallet that is made while it is there', async () => {
    start({ [NOTES]: onPurpose }, copyOf(null));
    const window = await newWindow();
    database.put(withB);
    await window.create(A);
    expect(browser.local.all()[NOTES]).toEqual({ ...besideUnknown, gone: ['one'] });
    expect(database.all()).toEqual({ wallet: withB });
    expect(await opened()).toBe(idOf(A));
    expect(asides()).toEqual([aside]);
  });
  it('refuses a removal without the note', async () => {
    start({ [ROOT]: A }, { ...copyOf(A), rest });
    browser.local.before.set('set', failing);
    await expect((await worker()).remove(A)).rejects.toMatchObject({ refusal: 'silent' });
    expect(both()).toEqual({ local: { [ROOT]: A }, copy: { wallet: { ...copyOf(A), rest } } });
  });
});

describe('what was put aside', () => {
  it('is there once, also when the start is broken off before the new copy is made', async () => {
    vi.useFakeTimers();
    try {
      for (let count = 0, isBrokenOff = true; isBrokenOff; count += 1) {
        start({ [ROOT]: A, [NOTES]: besideUnknown }, copyOf(B));
        isBrokenOff = await isBrokenOffAfter(count, workerStarts);
        expect(await opened()).toBe(idOf(A));
        expect(asides()).toEqual([{ fingerprints: ['e87a850b'], content: copyOf(B) }]);
        expect(browser.local.all()[NOTES]).toEqual(nothingNoted);
        expect(database.all()).toEqual({ wallet: copyOf(A) });
      }
    } finally {
      vi.useRealTimers();
    }
  });
  const aside = { 'cat21:put-aside:1': { fingerprints: ['another'], content: B } };
  it('goes in the call that deletes the own wallet, also when another wallet is in it', async () => {
    start({ ...aside, [ROOT]: A }, copyOf(A));
    let before: unknown;
    browser.local.before.set('remove', () => {
      before = browser.local.all();
    });
    await (await worker()).remove(A);
    expect(before).toMatchObject(aside);
    expect(browser.local.all()).toEqual(afterRemovalOf(A));
  });
  it('goes in the write that puts another wallet in place, also when another one is in it', async () => {
    start({ ...aside, [ROOT]: A }, copyOf(A));
    await (await newWindow()).replace(C, false);
    expect(browser.local.writes).toEqual([
      {
        ...freshLimits,
        'cat21:put-aside:1': null,
        [ROOT]: C,
        [NOTES]: { ...nothingNoted, gone: [idOf(A)] },
      },
    ]);
    expect(asides()).toEqual([]);
  });
  it('is still there when the removal fails or is broken off before that call', async () => {
    start({ ...aside, [ROOT]: A }, copyOf(A));
    browser.local.before.set('remove', failing);
    await expect((await worker()).remove(A)).rejects.toThrow('unknown');
    expect(browser.local.all()).toMatchObject(aside);
    vi.useFakeTimers();
    try {
      for (const count of [0, 1, 2, 3]) {
        start({ ...aside, [ROOT]: A }, copyOf(A));
        const { remove } = await worker();
        expect(await isBrokenOffAfter(count, () => remove(A))).toBe(true);
        expect(browser.local.all()).toMatchObject({ ...aside, [ROOT]: A });
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it('is still there when the other wallet is not stored', async () => {
    for (const fail of [
      () => browser.local.before.set('set', failing),
      () => database.before.set('get', failing),
    ]) {
      start({ ...aside, [ROOT]: A }, copyOf(A));
      const window = await newWindow();
      fail();
      await expect(window.replace(C, false)).rejects.toMatchObject({ refusal: 'silent' });
      expect(browser.local.all()).toEqual({ ...aside, [ROOT]: A });
    }
  });
  it('is still there when the step that puts another wallet in place is broken off before', async () => {
    vi.useFakeTimers();
    try {
      for (const count of [0, 1]) {
        start({ ...aside, [ROOT]: A }, copyOf(A));
        const window = await newWindow();
        expect(await isBrokenOffAfter(count, () => window.replace(C, false))).toBe(true);
        expect(browser.local.all()).toEqual({ ...aside, [ROOT]: A });
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([
    ['goes with a new password when no wallet can be read in it', [], true],
    ['goes with a new password when the same wallet is in it', ['e87a850b'], true],
    ['stays with a new password when another wallet is in it', ['another'], false],
    ['stays with a new password when another wallet is in it too', ['e87a850b', 'another'], false],
  ])('%s', async (_, fingerprints, isGone) => {
    const entry = { 'cat21:put-aside:1': { fingerprints, content: 'any' } };
    start({ ...entry, logs: ['a line'], [ROOT]: A }, copyOf(A));
    await (await newWindow()).replace(A2, true);
    expect(browser.local.all()).toEqual({
      ...(isGone ? { 'cat21:put-aside:1': null } : entry),
      logs: ['a line'],
      [ROOT]: A2,
      [NOTES]: { ...nothingNoted, gone: [idOf(A)] },
    });
  });
  it.each([
    ['stays', 'a salt of another wallet', { wallet: { salt: 'another salt', keys: [] } }],
    ['stays', 'a key of another wallet', { rest: { encryptedSecretKey: 'B' } }],
    ['stays', 'the wallet of another one as text', { wallet: '{"salt":"another salt"}' }],
    ['goes', 'the salt of that wallet', { wallet: { salt: 'a salt', keys: [] } }],
  ])(
    '%s with a new password when no key can be read in it, but %s',
    async (does, _what, content) => {
      start({ [ROOT]: A }, content);
      const window = await newWindow();
      const entry = { fingerprints: [], content };
      expect(asides()).toEqual([entry]);
      await window.replace(A2, true);
      // `null` reads like no entry.
      expect(asides()).toEqual([does === 'goes' ? null : entry]);
    }
  );
  /** Where an older layout has a wallet, here another one than that of the state. */
  const olderKeys = { entities: { default: { type: 'software', encryptedSecretKey: 'B' } } };
  it.each([
    ['stays', 'and another key is beside it', { ...copyOf(A2), rest: { encryptedSecretKey: 'B' } }],
    ['goes', 'under an old password', { ...copyOf(A2), gone: 'no list' }],
    ['goes', 'in a state with the id of something else', { ...A2, networks: { ids: ['mine'] } }],
    ['stays', 'in a state with another wallet', { ...A2, wallets: { ids: ['cafebabe'] } }],
    ['stays', 'in a state with a key of an older layout', { ...A2, keys: olderKeys }],
    ['stays', 'in a state with such a key as text', { ...A2, keys: JSON.stringify(olderKeys) }],
    ['stays', 'in a state with such a text cut off', { ...A2, keys: '{"encryptedSecretKey":"B' }],
    ['goes', 'in a state with other text', { ...A2, settings: 'the id of a theme' }],
  ])('%s with a new password when the same wallet is in it, %s', async (does, _what, content) => {
    const entry = { fingerprints: ['e87a850b'], content };
    start({ 'cat21:put-aside:1': entry, [ROOT]: A }, copyOf(A));
    await (await newWindow()).replace(walletRoot('anew'), true);
    expect(asides()).toEqual([does === 'goes' ? null : entry]);
  });
  it.each([
    ['stays', 'the key of another wallet', { default: { encryptedSecretKey: 'B' } }],
    ['stays', 'the salt of another wallet', { default: { salt: 'another salt' } }],
    ['goes', 'the id of something else', { default: { id: 'mine' } }],
  ])(
    '%s with a new password when it is a damaged state with %s in an older part',
    async (does, _what, entities) => {
      const softwareKeys = { ids: [], entities: {} };
      const content = { softwareKeys, keys: { entities }, _persist: { version: 3 } };
      const entry = { fingerprints: [], content };
      start({ 'cat21:put-aside:1': entry, [ROOT]: A }, copyOf(A));
      await (await newWindow()).replace(A2, true);
      expect(asides()).toEqual([does === 'goes' ? null : entry]);
    }
  );
  it('stays with a new password when a key in it has no name', async () => {
    const [own] = copiedWalletOf(A)?.keys ?? [];
    const wallet = { salt: 'a salt', keys: [own, { encryptedSecretKey: 'of nobody knows whom' }] };
    const content = { version: 1, wallet, gone: 'no list' };
    start({ [ROOT]: A }, content);
    const window = await newWindow();
    const entry = { fingerprints: ['e87a850b', null], content };
    expect(asides()).toEqual([entry]);
    await window.replace(A2, true);
    expect(asides()).toEqual([entry]);
  });
});

describe('the service worker beside a stored wallet it stopped for', () => {
  /** The key of the unlock, as whoever signs in it reads it. */
  async function signing() {
    const { unlockedSessionAfter } = await worker();
    const { startStoredWallet } = await import('./start-stored-wallet');
    const session = unlockedSessionAfter(startStoredWallet());
    return () => session.get('encryptionKey');
  }

  it('signs for nobody, also when nobody can say which wallet is stored', async () => {
    start({ [ROOT]: A }, copyOf(B));
    await browser.session.put(unlockOf(A));
    const keyNow = await signing();
    expect(await keyNow()).toEqual({});
    // The unlock itself is there.
    const { unlockedSession } = await worker();
    expect(await unlockedSession.get('encryptionKey')).toEqual({ encryptionKey: 'of the unlock' });
    browser.local.before.set('get', failing);
    expect(await keyNow()).toEqual({});
    // Also when only the question which wallet is stored failed, and the next read answers.
    const answers = [failing];
    browser.local.before.set('get', () => answers.pop()?.());
    expect(await keyNow()).toEqual({});
    expect(answers).toEqual([]);
  });
  it('signs for the wallet that is stored after it', async () => {
    start({ [ROOT]: A }, copyOf(B));
    const keyNow = await signing();
    expect(await keyNow()).toEqual({});
    await (await worker()).remove(A);
    expect(await opened()).toBe(idOf(B));
    await browser.session.put(unlockOf(B));
    expect(await keyNow()).toEqual({ encryptionKey: 'of the unlock' });
  });
  it('signs for a wallet that opens', async () => {
    start({ [ROOT]: A }, copyOf(A));
    await browser.session.put(unlockOf(A));
    expect(await (await signing())()).toEqual({ encryptionKey: 'of the unlock' });
  });
});

describe('a start whose storage fails before the wallet was compared', () => {
  /** The key as whoever signs reads it, after a start of the service worker that knows nothing. */
  async function signingAfterNoAnswer() {
    const { unlockedSessionAfter } = await worker();
    const { startStoredWallet } = await import('./start-stored-wallet');
    browser.local.before.set('get', failing);
    const starting = startStoredWallet();
    expect(await starting).toMatchObject({ stop: null, isNotCompared: true });
    browser.local.before.clear();
    const session = unlockedSessionAfter(starting);
    return () => session.get('encryptionKey');
  }
  const goneA = { ...nothingNoted, gone: [idOf(A)] };

  it.each<[string, Record<string, unknown>, unknown]>([
    ['is one of two', {}, copyOf(B)],
    ['is gone', { [NOTES]: goneA }, copyOf(null)],
    ['is gone, and nobody knows the copy', { [NOTES]: goneA }, { version: 2 }],
    ['is gone, and another one takes its place', { [NOTES]: goneA }, copyOf(B)],
  ])(
    'compares before the first key: nobody signs with a wallet that %s',
    async (_is, notes, copy) => {
      start({ [ROOT]: A, ...notes }, copy);
      await browser.session.put(unlockOf(A));
      expect(await (await signingAfterNoAnswer())()).toEqual({});
    }
  );
  it('compares once for all who ask, and signs for a wallet that opens', async () => {
    start({ [ROOT]: A }, copyOf(null));
    await browser.session.put(unlockOf(A));
    const keyNow = await signingAfterNoAnswer();
    const locks = lockManager();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
    const key = { encryptionKey: 'of the unlock' };
    expect(await Promise.all([keyNow(), keyNow()])).toEqual([key, key]);
    expect(await keyNow()).toEqual(key);
    expect(locks.asked).toHaveLength(1);
    // The comparison made the copy, once.
    expect(database.all()).toEqual({ wallet: copyOf(A) });
    expect(database.durabilities).toEqual(['strict']);
  });
  it('signs for nobody while the storage goes on failing, and compares again when asked', async () => {
    start({ [ROOT]: A }, copyOf(A));
    await browser.session.put(unlockOf(A));
    const keyNow = await signingAfterNoAnswer();
    browser.local.before.set('get', failing);
    expect(await keyNow()).toEqual({});
    browser.local.before.clear();
    expect(await keyNow()).toEqual({ encryptionKey: 'of the unlock' });
  });
  it('signs for nobody when the second comparison fails too and the storage answers after it', async () => {
    start({ [ROOT]: A }, copyOf(B));
    await browser.session.put(unlockOf(A));
    const keyNow = await signingAfterNoAnswer();
    const answers = [failing];
    browser.local.before.set('get', () => answers.pop()?.());
    expect(await keyNow()).toEqual({});
    expect(answers).toEqual([]);
  });
  it('opens no window, also when the storage answers right after it', async () => {
    start({ [ROOT]: A }, copyOf(B));
    const answers = [failing];
    browser.local.before.set('get', () => answers.pop()?.());
    expect(await opened()).toBe('StoredWalletError: unreadable');
    expect(answers).toEqual([]);
  });
});

describe('a start that opens the wallet', () => {
  const opens = { ...nothingToSay, walletId: idOf(A) };
  it.each<[string, unknown, boolean, (() => void)?]>([
    ['holds the same wallet', copyOf(A), false],
    ['holds none', copyOf(null), false],
    ['holds one that is gone', copyOf(B, [idOf(B)]), false],
    ['gives no answer', copyOf(A), true, () => void database.before.set('get', failing)],
    ['is of a newer version', { version: 2 }, true],
    ['cannot be read, and is put aside', unreadableWithB, false],
    [
      'cannot be read, and cannot be put aside',
      unreadableWithB,
      true,
      () => void browser.local.before.set('set', failing),
    ],
  ])('says whether nobody could read the copy: it %s', async (_, copy, isCopyUnread, fail) => {
    start({ [ROOT]: A }, copy);
    fail?.();
    expect(await workerStarts()).toEqual({ ...opens, isCopyUnread });
  });
  it('has nothing to say beside a Ledger, whose copy is none', async () => {
    start({ [ROOT]: ledger }, { version: 2 });
    expect(await workerStarts()).toEqual({ ...opens, walletId: idOf(ledger) });
  });
});

describe('a state of a newer version', () => {
  it('opens when its wallet can be read, and the start writes nothing in either place', async () => {
    const newer = { ...A, _persist: { version: 4, rehydrated: true } };
    start({ [ROOT]: newer }, copyOf(B, [idOf(B)]));
    const before = both();
    expect(await opened()).toBe(idOf(A));
    expect(both()).toEqual(before);
  });
  it.todo('is not written over by the wallet of the copy, also when a list names it');
  it('stops the start when its notes cannot be read', async () => {
    start({ [ROOT]: { ...A, _persist: { version: 4 } }, [NOTES]: 'no notes' }, copyOf(B));
    const before = both();
    expect(await opened()).toBe('StoredWalletError: unreadable');
    expect(both()).toEqual(before);
  });
});

describe('a state of an older layout', () => {
  const older = {
    keys: {
      ids: ['default'],
      entities: { default: { type: 'software', encryptedSecretKey: 'A', salt: 'a salt' } },
    },
    _persist: { version: 1, rehydrated: true },
  };
  it('opens first, and the copy is made once it is stored in the layout of today', async () => {
    start({ [ROOT]: older });
    const window = await newWindow();
    expect(nameOfStored()).toBe(idOf(A));
    expect(database.all()).toEqual({});
    await window.store(A);
    await workerStarts();
    expect(database.all()).toEqual({ wallet: copyOf(A) });
  });
  it('is compared by its name, so one that is gone does not open', async () => {
    start({ [ROOT]: older }, copyOf(B, [idOf(A)]));
    expect(await opened()).toBe(idOf(B));
  });
});

describe('a wallet on a Ledger', () => {
  it('is there after it was removed, connected again and started', async () => {
    start({ [NOTES]: onPurpose });
    for (const _time of [1, 2]) {
      const window = await newWindow();
      await window.store(ledger);
      expect(await opened()).toBe(idOf(ledger));
      expect(browser.local.all()[NOTES]).toEqual(nothingNoted);
      await window.remove();
      expect(await opened()).toBeNull();
    }
  });
  it('stays when it was connected after a wallet with words was removed, which stays gone', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    await window.remove();
    await window.store(ledger);
    database.put(copyOf(A));
    expect(await opened()).toBe(idOf(ledger));
    expect(database.all()).toEqual({ wallet: copyOf(null, [idOf(A)]) });
  });
});

describe('the time and the turn', () => {
  it('a start beside a change never brings back what was stored before it', async () => {
    start({ [ROOT]: A }, copyOf(A));
    const window = await newWindow();
    await Promise.all([window.replace(B, false), workerStarts(), workerStarts()]);
    expect(nameOfStored()).toBe(idOf(B));
    expect(database.all()).toEqual({ wallet: copyOf(B, [idOf(A)]) });
  });
  it.each([
    ['open', 'does not answer', A],
    ['open', 'does not answer', undefined],
    ['put', 'cannot be emptied in time', ledger],
  ] as const)(
    'a copy whose "%s" %s does not keep a window from opening',
    async (step, _says, root) => {
      vi.useFakeTimers();
      try {
        const local = {
          ...(root && { [ROOT]: root }),
          [NOTES]: { ...nothingNoted, gone: [idOf(A)] },
        };
        const noWallet = { [NOTES]: onPurpose };
        if (root === ledger) start(local, copyOf(A));
        else start(root ? { [ROOT]: root } : noWallet, copyOf(A));
        database.before.set(step, () => new Promise<void>(() => undefined));
        const window = opened();
        await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await window).toBe(walletIdOf(root));
      } finally {
        vi.useRealTimers();
      }
    }
  );
  it.each(['open', 'get', 'put', 'store'] as const)(
    'a copy whose "%s" never answers holds nobody up longer than another window waits',
    async step => {
      vi.useFakeTimers();
      /** How long `run` takes. */
      async function timeOf(run: () => Promise<unknown>) {
        const began = Date.now();
        let isOver = false;
        void run().then(() => (isOver = true));
        while (!isOver && Date.now() - began < 60_000) await vi.advanceTimersByTimeAsync(50);
        return Date.now() - began;
      }
      try {
        const { BESIDE_LIMIT_MS, READ_LIMIT_MS } = await import('./wallet-of-window');
        const { COPY_LIMIT_MS } = await import('./wallet-copy');
        // One call that ends without an answer leaves its step the time to write what follows.
        expect(COPY_LIMIT_MS).toBeLessThan(BESIDE_LIMIT_MS);
        expect(BESIDE_LIMIT_MS).toBeLessThan(READ_LIMIT_MS);

        start({ [ROOT]: A, [NOTES]: begunA }, copyOf(A));
        database.before.set(step, never);
        vi.resetModules();
        const { startStoredWallet } = await import('./start-stored-wallet');
        expect(await timeOf(startStoredWallet)).toBeLessThanOrEqual(BESIDE_LIMIT_MS);

        // Before the change and after it, both together.
        start({ [ROOT]: A }, copyOf(A));
        database.before.set(step, never);
        const { remove } = await worker();
        expect(await timeOf(() => remove(A))).toBeLessThanOrEqual(READ_LIMIT_MS);
        expect(browser.local.all()).toEqual(afterRemovalOf(A));

        // A refusal asks the copy twice too: before the change, and once it is not stored.
        start({ [ROOT]: A }, copyOf(A));
        const window = await newWindow();
        database.before.set(step, never);
        const replaced = timeOf(() => window.replace(B, false).catch(() => undefined));
        expect(await replaced).toBeLessThanOrEqual(READ_LIMIT_MS);
        expect(nameOfStored()).toBe(idOf(A));
      } finally {
        vi.useRealTimers();
      }
    }
  );
  it.todo('every read and write of the copy is inside the one lock');
  it('the service worker signs for nobody before its start has compared', async () => {
    start({ [ROOT]: A }, copyOf(A));
    await browser.session.put(unlockOf(A));
    const { unlockedSession, unlockedSessionAfter } = await worker();
    const compared = Promise.withResolvers<typeof nothingToSay>();
    const answered = vi.fn();
    const answer = unlockedSessionAfter(compared.promise).get('encryptionKey').then(answered);
    expect(await unlockedSession.get('encryptionKey')).toEqual({ encryptionKey: 'of the unlock' });
    expect(answered).not.toHaveBeenCalled();
    // What the start did meanwhile counts.
    await browser.local.put({ [NOTES]: begunA });
    compared.resolve(nothingToSay);
    await answer;
    expect(answered).toHaveBeenCalledWith({});
  });
  it('a window opens after the start of the service worker that waits ahead of it', async () => {
    start({ [ROOT]: A, [NOTES]: begunA }, copyOf(B));
    const held = Promise.withResolvers<void>();
    void navigator.locks.request('cat21-stored-wallet', () => held.promise);
    const starting = workerStarts();
    await vi.waitFor(() => expect(navigator.locks).toMatchObject({ open: 2 }));
    const window = opened();
    await vi.waitFor(() => expect(navigator.locks).toMatchObject({ open: 4 }));
    held.resolve();
    await starting;
    expect(await window).toBe(idOf(B));
    expect(browser.local.all()[NOTES]).toEqual({ ...nothingNoted, gone: [idOf(A)] });
  });
  it.each(['the unlock', 'the start'])(
    'when a window unlocks beside a start that finishes a removal, %s wins alone',
    async first => {
      start({ [ROOT]: A }, copyOf(A));
      const { page } = await newWindow();
      await browser.session.put({ encryptionKey: null });
      await browser.local.put({ [NOTES]: begunA });
      const isUnlockFirst = first === 'the unlock';
      const { startStoredWallet } = await import('./start-stored-wallet');
      function unlock() {
        return page
          .whileUnlocking(() => browser.session.put(unlockOf(A)))
          .then(
            () => 'unlocked',
            (error: unknown) => String(error)
          );
      }
      const steps = isUnlockFirst ? [unlock, startStoredWallet] : [startStoredWallet, unlock];
      const answers = await Promise.all(steps.map(step => step()));
      expect(answers).toContain(isUnlockFirst ? 'unlocked' : 'StoredWalletError: changed');
      // Never unlocked without a stored wallet, and never a wallet that goes and is unlocked.
      expect(browser.local.all()[ROOT]).toEqual(isUnlockFirst ? A : undefined);
      expect(browser.session.all()).toEqual(isUnlockFirst ? unlockOf(A) : {});
    }
  );
});
