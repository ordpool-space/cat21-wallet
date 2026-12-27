/**
 * @test-kind unit
 * Real:   the stored wallet with all that lies beside it, one set of modules per window
 * Faked:  the browser's storage, database and lock manager, one of each for all windows
 * Proves: while the switch is off, the wallet stores what it stores without a second copy
 */
import { browserDatabase } from '@tests/unit/browser-database';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { freshLimits } from '@tests/unit/fresh-limits';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const ROOT = 'persist:root';
const A = storedRoot();
const B = storedRoot({ wallet: 'two' });
const ledger = { wallets: { ids: ['x'], entities: { x: { type: 'ledger' } } } };

let browser: ReturnType<typeof browserStorage>;
let database: ReturnType<typeof browserDatabase>;
const opens = vi.fn();
beforeEach(() => {
  browser = browserStorage();
  database = browserDatabase();
  for (const step of ['open', 'delete'] as const) database.before.set(step, opens);
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  vi.stubGlobal('indexedDB', database.indexedDB);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
});
afterEach(() => vi.unstubAllGlobals());

async function openWindow() {
  vi.resetModules();
  const page = await import('./wallet-of-window');
  const { storage } = await import('./storage-driver');
  const { clearChromeStorage, goesWithWallet } = await import('./goes-with-wallet');
  const { besideStoredWallet: beside } = await import('./beside-stored-wallet');
  await storage.getItem();
  page.endStart('loaded');
  function beforeWrite() {
    return undefined;
  }
  return {
    ...page,
    create: (root: unknown) =>
      page.createStoredWallet(root, beforeWrite, goesWithWallet.fresh, beside),
    replace: (root: unknown, other: typeof goesWithWallet | null) =>
      page.replaceStoredWallet(root, {
        replacedId: page.ownWalletId() ?? '',
        other,
        beforeWrite,
        beside,
      }),
    store: (root: Record<string, unknown>) => storage.setItem('', root),
    remove: () => page.removeOwnWallet(clearChromeStorage),
    goesWithWallet,
  };
}

it('an installation, a start and every change write no note and open no database', async () => {
  const worker = await import('./start-stored-wallet');
  await worker.noteInstallation();
  await worker.startStoredWallet();
  expect(browser.local.all()).toEqual({});
  const page = await openWindow();
  // The whole storage each time, so a note would be seen.
  await page.create(A);
  expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: A });
  await page.whileUnlocking(() => Promise.resolve());
  const dark = { ...A, settings: { theme: 'dark' } };
  await page.store(dark);
  expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: dark });
  const anew = storedRoot({ wallet: 'stored anew' });
  await page.replace(anew, null);
  expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: anew });
  await page.replace(B, page.goesWithWallet);
  expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: B });
  await page.remove();
  expect(browser.local.all()).toEqual(freshLimits);
  // Also with nothing stored a removal empties the rest and begins the limits anew.
  await browser.local.put({ logs: ['a line'], 'cat21:agent-limits': 'of before' });
  await page.remove();
  expect(browser.local.all()).toEqual(freshLimits);
  await page.store(ledger);
  expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: ledger });
  await openWindow();
  await worker.startStoredWallet();
  expect(browser.local.all()).toEqual({ ...freshLimits, [ROOT]: ledger });
  expect(database.all()).toBeNull();
  expect(opens).not.toHaveBeenCalled();
});
