/**
 * @test-kind unit
 * Real:   appended-lists.ts and wallet-of-window.ts, loaded once per window
 * Faked:  the browser's storage and lock manager
 * Proves: a window touches the lists beside its own wallet only
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ID = 'cat21:wallet-generation';
const ROOT = 'persist:root';
const root = { softwareKeys: { ids: ['a'], entities: { a: { encryptedSecretKey: 'x' } } } };
const QUEUE = 'backgroundAnalyticsRequests';

let browser: ReturnType<typeof browserStorage>;

function whileShown() {
  return undefined;
}
function start(local: Record<string, unknown>) {
  browser = browserStorage({ local });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
}
async function newWindow() {
  vi.resetModules();
  const wallet = await import('./wallet-of-window');
  const lists = await import('./appended-lists');
  return {
    ...wallet,
    addLine: (line: string) =>
      lists.changeList('logs', list => [...(Array.isArray(list) ? list : []), line]),
    takeQueue: () => lists.takeList(QUEUE),
  };
}
async function openWindow() {
  const page = await newWindow();
  await page.openStoredWallet();
  page.endStart('loaded');
  return page;
}

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  start({ [ROOT]: root, [ID]: 'one', logs: ['of one'], [QUEUE]: ['event of one'] });
});
afterEach(() => vi.unstubAllGlobals());

const ofTheNext = { [ROOT]: root, [ID]: 'two', logs: ['of two'], [QUEUE]: ['event of two'] };

describe('the lists of the next wallet', () => {
  it.each(['told', 'not told'])('stay as they are for an old window that was %s', async how => {
    const page = await openWindow();
    if (how === 'not told') browser.stopTelling();
    await browser.local.put(ofTheNext);
    expect(page.oldWindow()).toBe(how === 'told' ? 'changed' : null);
    await page.addLine('of one');
    expect(await page.takeQueue()).toBeUndefined();
    expect(browser.local.all()).toEqual(ofTheNext);
  });

  it('stay as they are for a window that is told while its line waits for its turn', async () => {
    const page = await openWindow();
    const adding = page.addLine('of one');
    await browser.local.put(ofTheNext);
    await adding;
    expect(browser.local.all()).toEqual(ofTheNext);
  });

  it('stay as they are for a window that was opened without a wallet', async () => {
    start({});
    const page = await openWindow();
    browser.stopTelling();
    await browser.local.put(ofTheNext);
    await page.addLine('of none');
    expect(await page.takeQueue()).toBeUndefined();
    expect(browser.local.all()).toEqual(ofTheNext);
  });

  it('stay as they are for a window that cannot say whether its new wallet was stored', async () => {
    const page = await openWindow();
    browser.local.before.set('set', () => {
      browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    });
    const change = page.replaceStoredWallet(root, {
      replacedId: 'one',
      other: null,
      beforeWrite: whileShown,
    });
    await expect(change).rejects.toMatchObject({ refusal: 'unknown' });
    browser.local.before.clear();
    const before = browser.local.all();
    expect(before[ID]).not.toBe('one');
    await page.addLine('of one');
    expect(await page.takeQueue()).toBeUndefined();
    expect(browser.local.all()).toEqual(before);
  });
});

describe('the lists of the stored wallet', () => {
  it('take a line of a window that did not read its wallet yet, and of the service worker', async () => {
    const page = await newWindow();
    await page.addLine('early');
    expect(browser.local.all()).toMatchObject({ logs: ['of one', 'early'] });
    expect(await page.takeQueue()).toEqual(['event of one']);
  });

  it('take a line of its own window, and of one without a wallet while none is stored', async () => {
    await (await openWindow()).addLine('mine');
    expect(browser.local.all()).toMatchObject({ logs: ['of one', 'mine'] });
    start({});
    await (await openWindow()).addLine('of none');
    expect(browser.local.all()).toEqual({ logs: ['of none'] });
  });
});
