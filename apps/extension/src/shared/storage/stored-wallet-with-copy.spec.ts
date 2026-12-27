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
import { afterEach, describe, expect, it, vi } from 'vitest';

import { copiedWalletOf } from './wallet-copy';
import { walletIdOf } from './wallet-of-window';

/**
 * The steps of a removal, in their order. "The notes" is one write: the name on the list, "on
 * purpose", and "begun" gone. Until then "begun" names the wallet, also once it is deleted.
 */
const stepsAfterNote = ['the copy emptied', 'the wallet deleted', 'the notes', 'the lists even'];
const removalSteps = ['"begun" noted', ...stepsAfterNote];
/** The same steps when the first note cannot be stored. */
const stepsWithoutNote = ['the unlock ended', ...stepsAfterNote];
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
/** One window, or the service worker, with what the wallet itself hands to each step. */
async function newWindow() {
  vi.resetModules();
  const page = await import('./wallet-of-window');
  const { storage } = await import('./storage-driver');
  const { clearChromeStorage, goesWithWallet } = await import('./goes-with-wallet');
  const { besideStoredWallet: beside } = await import('./beside-stored-wallet');
  await storage.getItem();
  page.endStart('loaded');
  function whileShown() {
    return undefined;
  }
  return {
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

// While no version of the wallet makes a copy: whatever the database does, nothing changes.
const NOTES = 'cat21:wallet-notes';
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
  await startStoredWallet();
}
const damaged = {
  ...A,
  softwareKeys: { ...A.softwareKeys, entities: { x: { type: 'software', id: 'x' } } },
};

// No copy is made, so a copy stands here only because a case puts it there.
describe('without a copy', () => {
  const answers = {
    answers: () => undefined,
    'fails at every call': () => Promise.reject(new Error('IO error')),
    'never answers': () => new Promise<void>(() => undefined),
  };

  it.each(Object.entries(answers))(
    'every change is stored and none is written, when the database %s',
    async (_says, answer) => {
      start();
      for (const step of ['open', 'get', 'put', 'store', 'delete'] as const)
        database.before.set(step, answer);
      const page = await newWindow();
      // The whole storage each time, so a note would be seen.
      await page.create(A);
      expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: A });
      const dark = walletRoot('A', 'dark');
      await page.store(dark);
      expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: dark });
      const anew = walletRoot('A, stored anew');
      await page.replace(anew, true);
      expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: anew });
      await page.replace(B, false);
      expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: B });
      await page.remove();
      expect(browser.local.all()).toEqual(freshLimits);
      await page.store(ledger);
      expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: ledger });
      await newWindow();
      expect(database.durabilities).toEqual([]);
      database.before.clear();
      expect(database.all()?.wallet).toBeUndefined();
    }
  );
});

describe('while the switch of the second copy is off', () => {
  it.todo('an installation, a start and every change write no note and open no database');
});

describe('the note that a removal has begun', () => {
  it.todo('is not there before the person confirmed the removal, also after a cancelled one');
  it.todo('is the walletIdOf of the stored wallet, not the fingerprint of its words');
  it.todo('is stored and read back before anything of the wallet is deleted');
  it.todo('is not written for a removal that names another wallet than the stored one');
  it.todo('is taken back and read back when the removal failed and the wallet is surely there');
  it.todo('stays when it cannot be taken back, and the outcome counts as not known');
  it.todo('stays when nobody can say whether the wallet is still there');
  it.todo('that cannot be taken back makes a refusal before the deletion "not known" too');
  it.todo('is waited for when its write hangs, so none lands after the lock was given back');
  it.todo('stays once no wallet is stored, whatever failed after the deletion');
  it.todo('goes in the write that puts the name on the list and notes "on purpose", not before');

  describe('while it stands', () => {
    it.todo('signs nothing in any window, and hands out nothing that was signed before it');
    it.todo('signs nothing for an agent or a site in the service worker');
    it.todo('refuses a new password and another wallet');
    it.todo('is taken back by an unlock that gets its turn before a start');
    it.todo('unlocks nothing when it cannot be taken back');
  });
});

describe('a removal', () => {
  it.todo('puts the name on the list, and "on purpose", in one write after the deletion');
  it.todo('has the name on no list while the wallet is stored');
  it.todo('is done also when that write fails, and the next start writes it');
  it.todo('leaves no wallet in the copy, and a start after it offers to make one');
  it.todo('goes on when the copy can be neither emptied nor deleted');
  it.todo('deletes an unreadable copy when no other wallet can be read in it');
  it.todo('goes on beside an unreadable copy with another wallet in it, which stays');
  it.todo('goes on beside a copy that is silent or of a newer version, which stays');
  it.todo('works for a state of a newer version');
  it.todo('goes on beside a copy of another wallet that no list names, which stays');
  it.todo('of a Ledger goes on beside such a copy, and that wallet comes back at the next start');
  it.todo('leaves the list in the local storage');
  it.todo('has ended the unlock before it waits for the notes, also when their write hangs');
  it.todo('has "on purpose" noted once it is finished, also by a start');
  it.todo(
    'that is broken off while the window stays open is not told as a wallet that is still there'
  );
  it.todo('of a damaged wallet is refused when the copy answers now and can bring it back');
  it.todo('of a damaged wallet needs no note, and changes nothing when it is broken off before');
  it.todo('of a damaged wallet goes on beside a copy that is silent');

  describe.each(removalSteps)('broken off after: %s', () => {
    it.todo('is finished by the next start: no wallet, no copy, and one can be made');
    it.todo('takes the limits and the unlock along when it is finished');
    it.todo('is finished at the start after next, when the next one is broken off too');
    it.todo('is finished beside a copy that is silent all the time, and no start stops');
    it.todo('leaves no wallet when the storage or the copy falls back to a step after the first');
  });
  it.todo('broken off before the note changes nothing');
  it.todo('broken off after each single write, whichever place it goes to, is finished');
  it.todo('is not finished by a start for a wallet that is only on the list');

  describe('broken off after the deletion, beside a window that is still open', () => {
    it.todo('is finished by the write of that window that stores a new wallet: one write for both');
    it.todo('is finished the same by the write that connects a Ledger');
    it.todo('makes the new wallet also when the copy still holds the removed one');
    it.todo('opens that new wallet after a restart, and does not delete it');
    it.todo('leaves the new wallet alone when the copy answers later with the removed one');
    it.todo('refuses every write of a window that still shows the removed wallet');
    it.todo('signs nothing in a window that still shows the removed wallet');
  });
});

describe('a removal whose note cannot be stored', () => {
  it.todo('is done once the copy surely holds nothing, as before without a copy');
  it.todo('ends the unlock first, so nothing is signed while it runs');
  it.todo('has the name on no list, that of the copy included, before the wallet is deleted');
  it.todo('tries the limits again in the write after the deletion');
  it.todo('is done also when that write fails, and says so in the log');
  it.todo('broken off after each single write opens the wallet or offers to make one');
  it.todo('removes nothing beside a copy of another wallet that no list names');
  it.todo('removes nothing beside a copy that is silent, of a newer version or stays full');

  describe.each(stepsWithoutNote)('broken off after: %s', () => {
    it.todo('opens the wallet at the next start, or offers to make one, and never stops');
  });
});

describe('a start deletes nothing', () => {
  it.todo('when another wallet is stored than the one the note names');
  it.todo('when the same words were restored after a removal that was broken off');
  it.todo('when the stored wallet cannot be read');
  it.todo('when the storage does not answer');
  it.todo('when the wallet changed between its look and its turn');
  it.todo('when the second of two new passwords was broken off and the storage falls back');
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
  it.todo('is tried again while another wallet is stored, whose own copy is never deleted');
});

describe('a wallet that is gone', () => {
  it.todo('does not come back when an old copy of it turns up again, which is deleted');
  it.todo('does not come back when the storage falls back to it: the new one comes from the copy');
  it.todo('can be restored with its words, has a new name and a copy again');
  it.todo('restored with its words opens beside an old copy from before, which never comes back');
  it.todo('is also one with the old password: only the new password opens the wallet after that');
  it.todo('restored with its words comes back from that copy when the stored one is lost');
});

describe('a start that stops writes nothing in either place', () => {
  const aIsGone = { ...nothingNoted, gone: [idOf(A)] };
  const newerCopy = { version: 2 };
  /** For what is not stored: today's page of it. For the rest the window opens what is stored. */
  const stops: Record<string, [Record<string, unknown>, unknown, string | null]> = {
    'what is stored cannot be read': [
      { [ROOT]: 'no state' },
      copyOf(B),
      'StoredWalletError: unreadable',
    ],
    'the notes cannot be read': [{ [ROOT]: A, [NOTES]: { gone: 'A' } }, copyOf(B), idOf(A)],
    'the stored wallet is damaged, and the copy holds none that may come back': [
      { [ROOT]: damaged, [NOTES]: aIsGone },
      copyOf(A),
      'StoredWalletError: unreadable',
    ],
    'the stored wallet is damaged, and nobody knows the copy': [
      { [ROOT]: damaged },
      newerCopy,
      'StoredWalletError: unreadable',
    ],
    'two wallets, and no note says which one is left': [{ [ROOT]: A }, copyOf(B), idOf(A)],
    'the stored wallet is gone, and the one after it is nowhere': [
      { [ROOT]: A, [NOTES]: aIsGone },
      copyOf(null),
      idOf(A),
    ],
    'the stored wallet is gone, and nobody knows the copy': [
      { [ROOT]: A, [NOTES]: aIsGone },
      newerCopy,
      idOf(A),
    ],
    'none is stored, nothing says why, and nobody knows the copy': [{}, newerCopy, null],
  };

  it.each(Object.entries(stops))('%s', async (_name, [local, copy, opens]) => {
    start(local, copy);
    const before = both();
    await workerStarts();
    expect(browser.session.all()).toEqual({ encryptionKey: 'of the unlock' });
    expect(await opened()).toBe(opens);
    expect(both()).toEqual(before);
    expect(browser.local.writes).toEqual([]);
    expect(database.durabilities).toEqual([]);
  });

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

// These two hold up in the browser only when it runs the calls in order, so they run there.
describe('in real Chromium, with a window and the service worker, before any copy is made', () => {
  it.todo('a deletion that comes late takes no record that was written after it');
  it.todo('a write that comes late is what the next read finds');
});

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
  it.todo('are never shorter after a start, a removal or a change, and hold every name either had');
  it.todo('are the same in both places after a start and before the copy is emptied');
  it.todo('are still in the local storage when the whole database of the copy was deleted');
  it.todo('are still there after a removal and after another wallet took the place');
  it.todo('make their place unreadable when they cannot be read, and are not taken for empty');
});

describe.each(Object.entries(refusedChanges))('%s', (_, refusal) => {
  it.todo('compares with the copy again directly before it empties it');
  it.todo('is refused when the copy holds another wallet no list names, and nothing changed');
  it.todo('is refused when nobody knows the copy, or it cannot be emptied, and nothing changed');
  it.todo(`says, when it is refused for the copy: ${refusal}`);
  it.todo('puts the old name on the list in the step that stores the new wallet');
  it.todo('puts the old name on the list of the copy only once the new wallet is stored');
  it.todo('makes the copy of the old wallet again when the new one surely was not stored');
  it.todo('is stored also when the new copy cannot be made, and the next start makes it');

  it.todo('broken off after each single write opens one of the two, and never stops');
  describe.each(changeSteps)('broken off after: $step', ({ opens }) => {
    it.todo(`opens the ${opens} wallet at the next start, with its password only, and never stops`);
    it.todo('opens one of the two also when one place falls back to an earlier step');
    it.todo('leaves nowhere a copy that the old password opens beside a newer wallet');
  });
  it.todo('comes back from the copy with the new password, not with the old one');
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
    });
    expect(browser.local.all()['cat21:spend-ledger']).toEqual({ sats: 900 });
    expect(database.all()).toEqual({ wallet: copyOf(A, ['two']) });
  });
  it('takes the place of a stored one that is gone', async () => {
    start({ [ROOT]: A }, copyOf(B, [idOf(A)]));
    expect(await opened()).toBe(idOf(B));
    expect(browser.local.all()[NOTES]).toEqual({ ...nothingNoted, gone: [idOf(A)] });
  });
  it('stays in the copy when that write fails, and the next start tries again', async () => {
    start({}, copyOf(A));
    browser.local.before.set('set', () => Promise.reject(new Error('IO error')));
    expect(await opened()).toBeNull();
    expect(both()).toEqual({ local: {}, copy: { wallet: copyOf(A) } });
    browser.local.before.clear();
    expect(await opened()).toBe(idOf(A));
  });
  it.todo('is there whole, with agent mode off, after a start that is broken off at any step');
  it.todo('has agent mode off until the person saves the limits again');
  it.todo('comes back without the Ledger a state held beside it');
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
  it.todo('leaves nothing of the wallet it takes the place of but the spend ledger');
  it('comes back once when a window and the service worker start together', async () => {
    start({}, copyOf(A));
    const [name] = await Promise.all([opened(), workerStarts()]);
    expect(name).toBe(idOf(A));
    expect(browser.local.writes).toHaveLength(1);
  });
  it.todo('is not written over by a new wallet that a window without one stores meanwhile');
});

describe('a damaged stored wallet', () => {
  function aside() {
    const names = Object.keys(browser.local.all()).filter(name =>
      name.startsWith('cat21:put-aside:')
    );
    return names.map(name => browser.local.all()[name]);
  }

  it('is put aside in the write that brings the other one back, byte for byte', async () => {
    start({ [ROOT]: damaged }, copyOf(A));
    expect(await opened()).toBe(idOf(A));
    expect(browser.local.writes).toHaveLength(1);
    expect(aside()).toEqual([{ fingerprints: ['x'], content: damaged }]);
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
    expect(aside()).toEqual(['earlier', { fingerprints: ['x'], content: damaged }]);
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

describe('no wallet, on purpose', () => {
  async function install() {
    vi.resetModules();
    await (await import('./start-stored-wallet')).noteInstallation();
  }
  const onPurpose = { ...nothingNoted, isEmptyOnPurpose: true };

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
  it.todo('lets a wallet be made, unlocked, removed and restored while the database never works');
  it('does not hold back a wallet that a copy holds once it can be read', async () => {
    start({ [NOTES]: onPurpose }, copyOf(A));
    database.before.set('get', () => Promise.reject(new Error('IO error')));
    expect(await opened()).toBeNull();
    database.before.clear();
    expect(await opened()).toBe(idOf(A));
    expect(browser.local.all()[NOTES]).toEqual(nothingNoted);
  });
  it.todo('refuses to make a wallet when the copy answers now and holds one no list names');
});

describe('no wallet, nothing says why, and the copy gives no answer', () => {
  it.todo('stops, and makes a wallet only once the person ticked that they need none from here');
  it.todo('stores nothing with the tick, so the next start asks again');
  it.todo('stores the wallet with the note of an unknown copy');
  it.todo('refuses to make one when the copy answers now and holds one no list names');
  it.todo('has the wallet of a copy that answers later put aside, and never deletes it');
  it.todo('lets a wallet be made, unlocked, removed and restored when no answer ever comes');
  it.todo('refuses a new password for that wallet, and changes nothing');
});

describe('a wallet that was stored while nobody could read the copy', () => {
  it.todo('is noted as such in the write that stores it: made, restored or a Ledger connected');
  it.todo('is not noted when the copy could be read');
  it.todo('opens when the copy answers with another wallet, after "Sign out" of a damaged one too');
  it.todo('has that other wallet put aside before its own copy is made, and once only');
  it.todo('opens, and keeps the copy and the note, when that wallet cannot be put aside');
  it.todo('is the same for a Ledger: it opens, and the copy and the note stay');
  it.todo('opens, and ends the same, when the start is broken off between these two steps');
  it.todo('does not open when a list names it, whatever this note says');
  it.todo('loses the note as soon as its own copy was read back, and not before');
  it.todo('stops beside another wallet once that note is gone');
  it.todo('has no note left after a removal');
});

describe('a copy that cannot be read', () => {
  it.todo('is put aside, read back and compared, and then a new one is made');
  it.todo('stays, and the wallet opens, when it cannot be put aside whole');
  it.todo('stays as it is when it is silent or of a newer version, and the wallet opens');
});

describe('what was put aside', () => {
  it.todo('is the whole content with the fingerprint of the wallet in it, so it can be read again');
  it.todo('is not among what outlives a removal, and the notes are');
  it.todo('goes in the call that deletes the own wallet, also when another wallet is in it');
  it.todo('goes in the write that puts another wallet in place, also when another one is in it');
  it.todo('is still there when the removal is broken off or fails before that call');
  it.todo('is still there when the other wallet is not stored');
  it.todo('goes with a new password when no wallet can be read in it');
  it.todo('goes with a new password when the same wallet is in it');
  it.todo('stays with a new password when another wallet is in it');
});

describe('a page that stopped beside a whole stored wallet', () => {
  it.todo('has "View Secret Key" and "Remove wallet": two wallets, gone, gone beside no answer');
  it.todo('has no "View Secret Key" for a Ledger');
  it.todo('shows the words only after the right password of the stored wallet');
  it.todo('leaves nothing unlocked after the words were shown: no unlock is in the session');
  it.todo('lets no site and no agent sign after the words were shown');
  it.todo('stores nothing when the words are shown');
  it.todo('asks for the usual confirmation before "Remove wallet"');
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
  it.todo('stops the start when its notes cannot be read');
});

describe('a state of an older layout', () => {
  it.todo('opens first and is stored in the layout of today; the copy is made after that');
  it.todo('is compared by its name, so one that is gone does not open');
});

describe('a wallet on a Ledger', () => {
  it.todo('gets no copy, and no note when it is removed');
  it('opens beside a copy, which stays', async () => {
    start({ [ROOT]: ledger }, copyOf(A));
    const before = both();
    expect(await opened()).toBe(idOf(ledger));
    expect(both()).toEqual(before);
    expect(nameOfStored()).toBe(idOf(ledger));
  });
  it.todo('is there after it was removed, connected again and started');
  it.todo('stays when it was connected after a wallet with words was removed, which stays gone');
});

describe('the time and the turn', () => {
  it.todo('a start beside a change never brings back what was stored before it');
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
        start(root === ledger ? local : { [ROOT]: root ?? null }, copyOf(A));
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
  it.todo('every read and write of the copy is inside the one lock');
  it.todo('the service worker signs for no agent and no site before its start has compared');
  it.todo('a window opens after the start of the service worker that waits ahead of it');
  it.todo('one window unlocks while the worker finishes a removal: exactly one of them wins');
  it.todo('no window is left unlocked without a stored wallet');
});
