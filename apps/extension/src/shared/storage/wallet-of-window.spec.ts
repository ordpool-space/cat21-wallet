/**
 * @test-kind unit
 * Real:   wallet-of-window.ts, loaded once per window
 * Faked:  the browser's storage and lock manager, one of each for all windows
 * Proves: a window writes only the wallet it was opened with
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ID = 'cat21:wallet-generation';
const ROOT = 'persist:root';

function walletRoot(encryptedSecretKey: string, theme = 'light') {
  return {
    settings: { theme },
    softwareKeys: {
      ids: ['e87a850b'],
      entities: { e87a850b: { type: 'software', id: 'e87a850b', encryptedSecretKey } },
      salt: `salt of ${encryptedSecretKey}`,
    },
    wallets: { ids: ['e87a850b'], entities: { e87a850b: { fingerprint: 'e87a850b' } } },
    _persist: { version: 3, rehydrated: true },
  };
}
/** As another window stores it once an unlock told the fingerprint. */
function withFingerprint(root: ReturnType<typeof walletRoot>, fingerprint: string) {
  const text = JSON.stringify(root).replaceAll('e87a850b', fingerprint);
  return JSON.parse(text) as unknown;
}
const emptyRoot = {
  settings: { theme: 'light' },
  softwareKeys: { ids: [], entities: {} },
  wallets: { ids: [], entities: {} },
  _persist: { version: 3, rehydrated: true },
};

let browser: ReturnType<typeof browserStorage>;
let locks: ReturnType<typeof lockManager>;

function start(local: Record<string, unknown> = {}, session: Record<string, unknown> = {}) {
  browser = browserStorage({ local, session });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
}
function whileShown() {
  return undefined;
}
/** A window of its own: its module, not opened yet. */
async function newWindow() {
  vi.resetModules();
  return import('./wallet-of-window');
}
async function openWindow() {
  const page = await newWindow();
  await page.openStoredWallet();
  page.endStart('loaded');
  return page;
}
const whenLeft = vi.fn<(cause: unknown) => void>();
const everything = { keep: ['cat21:spend-ledger'], isOfSession: () => true, whenLeft };
/** The service worker, asked by a window. */
async function workerRemoves(id: string | null) {
  const worker = await newWindow();
  await worker.removeStoredWallet(id, everything);
}

beforeEach(() => {
  locks = lockManager();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  start({ [ROOT]: walletRoot('first') });
  whenLeft.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the start of a window', () => {
  it.each(['reading', 'failed'] as const)('writes no state while it is %s', async is => {
    for (const root of [undefined, emptyRoot, walletRoot('first')]) {
      start(root === undefined ? {} : { [ROOT]: root });
      const page = await newWindow();
      await page.openStoredWallet();
      if (is === 'failed') page.endStart('failed');
      expect(page.stateAtStart()).toBe(is);
      const was = browser.local.all();
      const refused = { refusal: 'unreadable' };
      for (const state of [emptyRoot, walletRoot('second')]) {
        await expect(page.writeOwnState(state)).rejects.toMatchObject(refused);
        await expect(page.createStoredWallet(state, whileShown)).rejects.toMatchObject(refused);
        const replacing = page.replaceStoredWallet(state, {
          replacedId: page.ownWalletId() ?? '',
          other: null,
          beforeWrite: whileShown,
        });
        await expect(replacing).rejects.toMatchObject(refused);
      }
      expect(browser.local.all()).toEqual(was);
    }
  });

  it('ends once', async () => {
    const page = await newWindow();
    const told = vi.fn<() => void>();
    page.subscribeToStart(told);
    page.endStart('failed');
    page.endStart('loaded');
    expect(page.stateAtStart()).toBe('failed');
    expect(told).toHaveBeenCalledTimes(1);
  });
});

describe('the id of the stored wallet', () => {
  it('is set once for a wallet that has none, and the wallet itself is not written', async () => {
    const before = browser.local.all();
    const [first, second] = [await newWindow(), await newWindow()];
    await Promise.all([first.openStoredWallet(), second.openStoredWallet()]);
    const id = browser.local.all()[ID];
    expect(id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(browser.local.writes).toEqual([{ [ID]: id }]);
    expect(browser.local.all()).toEqual({ ...before, [ID]: id });
    expect([first.ownWalletId(), second.ownWalletId()]).toEqual([id, id]);
    expect([first.oldWindow(), second.oldWindow()]).toEqual([null, null]);

    const next = await openWindow();
    expect(next.ownWalletId()).toBe(id);
    expect(browser.local.writes).toHaveLength(1);
  });

  it('goes with the wallet', async () => {
    const page = await openWindow();
    await page.removeOwnWallet(workerRemoves);
    expect(browser.local.all()).toEqual({});
    expect(page.ownWalletId()).toBeNull();
    expect(page.oldWindow()).toBeNull();
  });

  it('is not made for settings alone', async () => {
    start({ [ROOT]: emptyRoot });
    const page = await openWindow();
    expect(page.ownWalletId()).toBeNull();
    expect(browser.local.writes).toEqual([]);
  });

  it('is another one for the same Secret Key restored', async () => {
    const page = await openWindow();
    const before = page.ownWalletId();
    await page.removeOwnWallet(workerRemoves);
    await page.createStoredWallet(walletRoot('first'), whileShown);
    expect(page.ownWalletId()).toEqual(expect.any(String));
    expect(page.ownWalletId()).not.toBe(before);
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('first'), [ID]: page.ownWalletId() });
    expect(page.oldWindow()).toBeNull();
  });
});

describe('a wallet whose id the storage does not take', () => {
  function takeNoWrite() {
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
  }
  function takeWrites() {
    browser.local.before.delete('set');
  }

  it('is opened, and nothing is signed or written with it', async () => {
    takeNoWrite();
    const before = browser.local.all();
    const page = await newWindow();
    await expect(page.openStoredWallet()).resolves.toEqual(walletRoot('first'));
    page.endStart('loaded');
    expect([page.isWithoutStoredId(), page.ownWalletId()]).toEqual([true, undefined]);
    expect([page.oldWindow(), page.hasLostWallet()]).toEqual([null, false]);

    const refused = { refusal: 'silent' };
    const step = vi.fn(() => Promise.resolve());
    const worker = vi.fn(workerRemoves);
    await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
    await expect(page.whileOwnWallet(step)).rejects.toMatchObject(refused);
    await expect(page.writeOwnState(walletRoot('first', 'dark'))).rejects.toMatchObject(refused);
    await expect(page.createStoredWallet(walletRoot('new'), whileShown)).rejects.toMatchObject(
      refused
    );
    await expect(
      page.replaceStoredWallet(walletRoot('new'), {
        replacedId: '',
        other: everything,
        beforeWrite: whileShown,
      })
    ).rejects.toMatchObject(refused);
    await expect(page.removeOwnWallet(worker)).rejects.toMatchObject(refused);
    await expect(page.lookAtStoredWallet()).rejects.toMatchObject(refused);
    expect(step).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
    expect(browser.local.all()).toEqual(before);
  });

  const nextSteps: [string, (page: Awaited<ReturnType<typeof openWindow>>) => Promise<unknown>][] =
    [
      ['a signature', page => page.assertOwnWallet()],
      ['a step beside it', page => page.whileOwnWallet(() => Promise.resolve())],
      ['a new state', page => page.writeOwnState(walletRoot('first'))],
      ['a look at it', page => page.lookAtStoredWallet()],
    ];
  it.each(nextSteps)('gets it with %s, once the storage takes it', async (_name, step) => {
    takeNoWrite();
    const page = await openWindow();
    const heldBack = vi.fn(() => Promise.resolve());
    const told = vi.fn<() => void>();
    page.onceIdIsStored(heldBack);
    page.subscribeToStoredId(told);
    await expect(page.storeMissingId()).rejects.toMatchObject({ refusal: 'silent' });
    expect(told).not.toHaveBeenCalled();
    takeWrites();
    await step(page);
    const id = browser.local.all()[ID];
    expect(id).toEqual(expect.any(String));
    expect([page.ownWalletId(), page.isWithoutStoredId()]).toEqual([id, false]);
    expect([told.mock.calls.length, heldBack.mock.calls.length]).toEqual([1, 1]);
    await page.writeOwnState(walletRoot('first', 'dark'));
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('first', 'dark'), [ID]: id });
    expect(page.oldWindow()).toBeNull();
    expect(heldBack).toHaveBeenCalledTimes(1);
  });

  it('has it with another read that stores it', async () => {
    takeNoWrite();
    const page = await openWindow();
    const told = vi.fn<() => void>();
    page.subscribeToStoredId(told);
    takeWrites();
    await expect(page.openStoredWallet()).resolves.toEqual(walletRoot('first'));
    const id = browser.local.all()[ID];
    expect(id).toEqual(expect.any(String));
    expect([page.ownWalletId(), page.isWithoutStoredId()]).toEqual([id, false]);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('is removed once the storage takes it', async () => {
    takeNoWrite();
    const page = await openWindow();
    takeWrites();
    await page.removeOwnWallet(workerRemoves);
    expect(browser.local.all()).toEqual({});
    expect(page.ownWalletId()).toBeNull();
  });

  it('is opened too when the storage never answers, also when the id lands later', async () => {
    vi.useFakeTimers();
    const answer = Promise.withResolvers<void>();
    browser.local.before.set('set', () => answer.promise);
    const page = await newWindow();
    const opening = page.openStoredWallet();
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(opening).resolves.toEqual(walletRoot('first'));
    page.endStart('loaded');
    answer.resolve();
    await vi.advanceTimersByTimeAsync(0);
    const id = browser.local.all()[ID];
    expect([page.ownWalletId(), page.oldWindow()]).toEqual([undefined, null]);
    await page.assertOwnWallet();
    expect(page.ownWalletId()).toBe(id);
    expect(browser.local.writes).toEqual([{ [ID]: id }]);
  });

  it.each(['told', 'not told'])('is another one once it changed elsewhere, %s', async how => {
    takeNoWrite();
    const page = await openWindow();
    takeWrites();
    if (how === 'not told') browser.stopTelling();
    await browser.local.put({ [ROOT]: walletRoot('second'), [ID]: 'two' });
    expect(page.oldWindow()).toBe(how === 'told' ? 'changed' : null);
    const refused = { refusal: 'changed' };
    await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
    await expect(page.writeOwnState(walletRoot('first'))).rejects.toMatchObject(refused);
    expect(page.oldWindow()).toBe('changed');
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('second'), [ID]: 'two' });
  });

  it.each(['changed', 'removed'])('has no missing id any more once it %s elsewhere', async how => {
    takeNoWrite();
    const page = await openWindow();
    const told = vi.fn<() => void>();
    page.subscribeToStoredId(told);
    expect(page.isWithoutStoredId()).toBe(true);
    if (how === 'changed') {
      await browser.local.put({ [ROOT]: walletRoot('second'), [ID]: 'two' });
    } else {
      await browser.chromeStorage.local.remove(ROOT);
      await expect(page.assertOwnWallet()).rejects.toMatchObject({ refusal: 'changed' });
    }
    expect([page.oldWindow(), page.isWithoutStoredId()]).toEqual([how, false]);
    expect(told).toHaveBeenCalledTimes(1);
    await expect(page.assertOwnWallet()).rejects.toMatchObject({ refusal: 'changed' });
  });

  it.each([
    ['told', walletRoot('first')],
    ['not told', walletRoot('first')],
    ['told', withFingerprint(walletRoot('first'), '73c5da0a')],
    ['not told', withFingerprint(walletRoot('first'), '73c5da0a')],
  ])('takes over the id another window gave the same wallet, %s', async (how, root) => {
    takeNoWrite();
    const page = await openWindow();
    takeWrites();
    if (how === 'not told') browser.stopTelling();
    const other = await openWindow();
    await other.writeOwnState(root);
    const id = browser.local.all()[ID];
    expect(other.ownWalletId()).toBe(id);
    expect([page.oldWindow(), page.isWithoutStoredId()]).toEqual([null, true]);
    await page.assertOwnWallet();
    expect([page.oldWindow(), page.isWithoutStoredId()]).toEqual([null, false]);
    expect(page.ownWalletId()).toBe(id);
    expect(browser.local.all()).toEqual({ [ROOT]: root, [ID]: id });
  });

  it('takes over an id told together with the same wallet', async () => {
    takeNoWrite();
    const page = await openWindow();
    takeWrites();
    await browser.local.put({ [ROOT]: walletRoot('first', 'dark'), [ID]: 'one' });
    expect(page.oldWindow()).toBeNull();
    await page.assertOwnWallet();
    expect([page.oldWindow(), page.ownWalletId()]).toEqual([null, 'one']);
  });

  const { softwareKeys } = walletRoot('first');
  it.each([
    [
      'the same key with another salt',
      { ...walletRoot('first'), softwareKeys: { ...softwareKeys, salt: 'another salt' } },
    ],
    [
      'another key with the same salt',
      {
        ...walletRoot('other'),
        softwareKeys: { ...walletRoot('other').softwareKeys, salt: softwareKeys.salt },
      },
    ],
    // As it is after a restore: the fingerprint is the same, the salt and the key are new.
    ['the same words with a new password', walletRoot('first, by a new password')],
  ])('takes over no id of %s, and none later', async (_, root) => {
    for (const isTold of [true, false]) {
      start({ [ROOT]: walletRoot('first') });
      takeNoWrite();
      const page = await openWindow();
      takeWrites();
      if (!isTold) browser.stopTelling();
      await browser.local.put({ [ROOT]: root, [ID]: 'two' });
      const refused = { refusal: 'changed' };
      if (isTold) expect(page.oldWindow()).toBe('changed');
      await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
      expect(page.oldWindow()).toBe('changed');

      // Its own wallet is stored again, with an id: it stays old.
      await browser.local.put({ [ROOT]: walletRoot('first'), [ID]: 'three' });
      await expect(page.storeMissingId()).resolves.toBeUndefined();
      await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
      await expect(page.writeOwnState(walletRoot('first', 'dark'))).rejects.toMatchObject(refused);
      expect([page.oldWindow(), page.ownWalletId()]).toEqual(['changed', undefined]);
      expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('first'), [ID]: 'three' });
    }
  });

  it('takes over no id of a Ledger, since all of them look the same', async () => {
    const ledger = { wallets: { ids: ['a'], entities: { a: { type: 'ledger' } } } };
    start({ [ROOT]: ledger });
    takeNoWrite();
    const page = await openWindow();
    takeWrites();
    await browser.local.put({ [ID]: 'one' });
    await expect(page.assertOwnWallet()).rejects.toMatchObject({ refusal: 'changed' });
    expect(page.oldWindow()).toBe('changed');
  });

  it('is none once it went elsewhere', async () => {
    takeNoWrite();
    const page = await openWindow();
    takeWrites();
    await browser.chromeStorage.local.remove(ROOT);
    await expect(page.assertOwnWallet()).rejects.toMatchObject({ refusal: 'changed' });
    expect(page.oldWindow()).toBe('removed');
    expect(browser.local.all()).toEqual({});
  });
});

describe('two windows of the same wallet', () => {
  it('are both not old when one corrects its fingerprint, however slow the storage is', async () => {
    const known = withFingerprint(walletRoot('first'), '73c5da0a');
    const [one, two] = [await openWindow(), await openWindow()];
    vi.useFakeTimers();
    const slow = () => new Promise<void>(resolve => setTimeout(resolve, 30_000));
    for (const step of ['get', 'set'] as const) browser.local.before.set(step, slow);
    const steps = Promise.all([
      two.writeOwnState(walletRoot('first', 'dark')),
      one.writeOwnState(known),
      two.assertOwnWallet(),
      two.writeOwnState(walletRoot('first')),
      one.writeOwnState(known),
      one.assertOwnWallet(),
    ]);
    await vi.advanceTimersByTimeAsync(600_000);
    await steps;
    expect([one.oldWindow(), two.oldWindow()]).toEqual([null, null]);
    expect(one.ownWalletId()).toBe(two.ownWalletId());
    expect(browser.local.all()[ROOT]).toEqual(known);
    expect(browser.local.writes.filter(write => ROOT in write)).toHaveLength(4);
  });
});

describe('what counts as a stored wallet', () => {
  it.each([
    ['a software key', { softwareKeys: { ids: ['a'], entities: { a: {} } } }],
    ['a Ledger', { wallets: { ids: ['a'], entities: { a: { type: 'ledger' } } } }],
    ['the layout before `softwareKeys`', { keys: { ids: ['default'], entities: { default: {} } } }],
    ['the Ledger of an older layout', { ledger: { bitcoin: { ids: ['a'], entities: { a: {} } } } }],
    ['the first version, as text', JSON.stringify({ keys: JSON.stringify({ ids: ['default'] }) })],
    ['text nobody can read', 'not a state'],
    ['a list', []],
  ])('%s', async (_, root) => {
    const { holdsWallet } = await newWindow();
    expect(holdsWallet(root)).toBe(true);
  });

  it.each([
    ['nothing', undefined],
    ['settings', emptyRoot],
    [
      'the settings of the first version, as text',
      JSON.stringify({ settings: '{"theme":"dark"}' }),
    ],
    ['an empty older Ledger', { ledger: { bitcoin: { ids: [], entities: {} } } }],
  ])('not %s', async (_, root) => {
    const { holdsWallet } = await newWindow();
    expect(holdsWallet(root)).toBe(false);
  });
});

/** What another window did meanwhile, and the first thing the browser tells of it. */
const changes: [string, 'removed' | 'changed', () => Promise<void>][] = [
  [
    'removed the wallet',
    'removed',
    async () => (await openWindow()).removeOwnWallet(workerRemoves),
  ],
  [
    'stored another wallet',
    'removed',
    async () => {
      const other = await openWindow();
      await other.removeOwnWallet(workerRemoves);
      await other.createStoredWallet(walletRoot('second'), whileShown);
    },
  ],
  [
    'stored the same wallet again',
    'removed',
    async () => {
      const other = await openWindow();
      await other.removeOwnWallet(workerRemoves);
      await other.createStoredWallet(walletRoot('first'), whileShown);
    },
  ],
  [
    'put another password on it',
    'changed',
    async () => {
      const other = await openWindow();
      const replacedId = other.ownWalletId();
      if (!replacedId) throw new Error('The window has no wallet');
      await other.replaceStoredWallet(walletRoot('again'), {
        replacedId,
        other: null,
        beforeWrite: whileShown,
      });
    },
  ],
];

describe.each(changes)('a window, after another one %s,', (_, is, change) => {
  it.each(['told by the browser', 'told by nobody'])('changes nothing, %s', async telling => {
    const page = await openWindow();
    if (telling === 'told by nobody') browser.stopTelling();
    await change();
    expect(page.oldWindow()).toBe(telling === 'told by nobody' ? null : is);
    const before = browser.local.all();
    const refusal = { refusal: 'changed' };
    await expect(page.writeOwnState(walletRoot('first', 'dark'))).rejects.toMatchObject(refusal);
    await expect(page.assertOwnWallet()).rejects.toMatchObject(refusal);
    await expect(page.whileOwnWallet(() => Promise.resolve())).rejects.toMatchObject(refusal);
    await expect(page.createStoredWallet(walletRoot('third'), whileShown)).rejects.toMatchObject(
      refusal
    );
    await expect(
      page.replaceStoredWallet(walletRoot('third'), {
        replacedId: 'any',
        other: everything,
        beforeWrite: whileShown,
      })
    ).rejects.toMatchObject(refusal);
    const worker = vi.fn(workerRemoves);
    await expect(page.removeOwnWallet(worker)).rejects.toMatchObject(refusal);
    expect(worker).not.toHaveBeenCalled();
    expect(browser.local.all()).toEqual(before);
    expect(page.ownWalletId()).toBeUndefined();
  });

  it('is not old when it opens afterwards', async () => {
    await openWindow();
    await change();
    const page = await openWindow();
    const { [ID]: id = null } = browser.local.all();
    expect(page.ownWalletId()).toBe(id);
    if (id === null) return;
    await page.writeOwnState(walletRoot('right', 'dark'));
    await page.assertOwnWallet();
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('right', 'dark'), [ID]: id });
  });
});

describe('a window that was opened before there was a wallet', () => {
  beforeEach(() => start());

  it('leaves the wallet another one made', async () => {
    const page = await openWindow();
    await (await openWindow()).createStoredWallet(walletRoot('second'), whileShown);
    const before = browser.local.all();
    expect(page.oldWindow()).toBe('changed');
    await expect(page.writeOwnState(emptyRoot)).rejects.toMatchObject({ refusal: 'changed' });
    await expect(page.createStoredWallet(walletRoot('mine'), whileShown)).rejects.toMatchObject({
      refusal: 'changed',
    });
    expect(browser.local.all()).toEqual(before);
  });

  it('leaves one that is stored without an id, and so does the service worker', async () => {
    const page = await openWindow();
    await browser.local.put({ [ROOT]: walletRoot('first') });
    const before = browser.local.all();
    await expect(page.writeOwnState(emptyRoot)).rejects.toMatchObject({ refusal: 'changed' });
    await expect(workerRemoves(null)).rejects.toMatchObject({ refusal: 'changed' });
    expect(browser.local.all()).toEqual(before);
    expect(page.oldWindow()).toBe('changed');
  });

  it('stores its settings, and a wallet under a new id in one step', async () => {
    const page = await openWindow();
    await page.writeOwnState(emptyRoot);
    expect(browser.local.all()).toEqual({ [ROOT]: emptyRoot });
    await page.createStoredWallet(walletRoot('mine'), whileShown);
    const id = page.ownWalletId();
    expect(id).toEqual(expect.any(String));
    expect(browser.local.writes.at(-1)).toEqual({ [ROOT]: walletRoot('mine'), [ID]: id });
    await page.writeOwnState(walletRoot('mine', 'dark'));
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('mine', 'dark'), [ID]: id });
  });

  it('gives a first Ledger its id in the step that stores it', async () => {
    const page = await openWindow();
    const ledger = { wallets: { ids: ['a'], entities: { a: { type: 'ledger' } } } };
    await page.writeOwnState(ledger);
    expect(browser.local.writes).toEqual([{ [ROOT]: ledger, [ID]: page.ownWalletId() }]);
    expect(page.oldWindow()).toBeNull();
  });

  it('stores also the state that follows while the first Ledger is being stored', async () => {
    start();
    const page = await openWindow();
    const wallets = { ids: ['a'], entities: { a: { type: 'ledger' } } };
    await Promise.all([
      page.writeOwnState({ wallets }),
      page.writeOwnState({ wallets, settings: { theme: 'dark' } }),
    ]);
    expect(browser.local.all()[ROOT]).toEqual({ wallets, settings: { theme: 'dark' } });
  });
});

describe('a change while the window opens', () => {
  async function anotherWallet() {
    await browser.local.put({ [ROOT]: walletRoot('second'), [ID]: 'the second' });
  }

  it('before the read: the window has the new wallet', async () => {
    const page = await newWindow();
    await anotherWallet();
    expect(await page.openStoredWallet()).toEqual(walletRoot('second'));
    page.endStart('loaded');
    await page.writeOwnState(walletRoot('second', 'dark'));
    expect(browser.local.all()[ROOT]).toEqual(walletRoot('second', 'dark'));
  });

  it('between the read and the first write: nothing is written', async () => {
    const page = await openWindow();
    browser.stopTelling();
    await anotherWallet();
    await expect(page.writeOwnState(walletRoot('first'))).rejects.toMatchObject({
      refusal: 'changed',
    });
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('second'), [ID]: 'the second' });
  });
});

describe('a storage that cannot be read', () => {
  async function expectNothingWritten(page: Awaited<ReturnType<typeof newWindow>>) {
    const before = browser.local.all();
    await expect(page.writeOwnState(emptyRoot)).rejects.toMatchObject({ refusal: 'unreadable' });
    await expect(page.createStoredWallet(walletRoot('new'), whileShown)).rejects.toMatchObject({
      refusal: 'unreadable',
    });
    await expect(page.removeOwnWallet(workerRemoves)).rejects.toMatchObject({
      refusal: 'unreadable',
    });
    await expect(page.assertOwnWallet()).rejects.toMatchObject({ refusal: 'unreadable' });
    expect(browser.local.all()).toEqual(before);
  }

  it('fails', async () => {
    const page = await newWindow();
    browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    await expect(page.openStoredWallet()).rejects.toMatchObject({ refusal: 'unreadable' });
    browser.local.before.delete('get');
    await expectNothingWritten(page);
  });

  it('has an id that is no text', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 7 });
    const page = await newWindow();
    await expect(page.openStoredWallet()).rejects.toMatchObject({ refusal: 'unreadable' });
    await expectNothingWritten(page);
  });

  it('answers after redux-persist went on without a state', async () => {
    vi.useFakeTimers();
    const page = await newWindow();
    const answer = Promise.withResolvers<void>();
    browser.local.before.set('get', () => answer.promise);
    const opening = expect(page.openStoredWallet()).rejects.toMatchObject({ refusal: 'silent' });
    await vi.advanceTimersByTimeAsync(4_999);
    await opening;
    browser.local.before.delete('get');
    answer.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await expectNothingWritten(page);
  });

  it('has a state nobody can read: the window writes none over it', async () => {
    start({ [ROOT]: 'not a state' });
    const page = await openWindow();
    await expect(page.writeOwnState(emptyRoot)).rejects.toMatchObject({ refusal: 'unreadable' });
    await expect(page.createStoredWallet(walletRoot('new'), whileShown)).rejects.toMatchObject({
      refusal: 'unreadable',
    });
    expect(browser.local.all()[ROOT]).toBe('not a state');
  });
});

describe('a wallet that is made while the storage is held', () => {
  beforeEach(() => {
    start();
    vi.useFakeTimers();
  });

  it('ends after its time, and is not stored once the lock is free', async () => {
    const page = await openWindow();
    const held = Promise.withResolvers<void>();
    void locks.request('cat21-stored-wallet', () => held.promise);
    const making = expect(
      page.createStoredWallet(walletRoot('new'), whileShown)
    ).rejects.toMatchObject({
      refusal: 'silent',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await making;
    held.resolve();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(browser.local.writes).toEqual([]);
    expect(page.ownWalletId()).toBeNull();
    await page.createStoredWallet(walletRoot('new'), whileShown);
    expect(browser.local.all()[ROOT]).toEqual(walletRoot('new'));
  });

  it('says that nobody knows when the write itself does not end, and writes nothing after', async () => {
    const page = await openWindow();
    const answer = Promise.withResolvers<void>();
    browser.local.before.set('set', () => answer.promise);
    const making = expect(
      page.createStoredWallet(walletRoot('new'), whileShown)
    ).rejects.toMatchObject({
      refusal: 'unknown',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await making;
    answer.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.local.all()[ROOT]).toEqual(walletRoot('new'));
    expect(page.oldWindow()).toBeNull();
    await expect(page.writeOwnState(emptyRoot)).rejects.toMatchObject({ refusal: 'unreadable' });
    expect(browser.local.writes).toHaveLength(1);
  });

  it('keeps the window as it was when the write fails', async () => {
    const page = await openWindow();
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    await expect(page.createStoredWallet(walletRoot('new'), whileShown)).rejects.toMatchObject({
      refusal: 'silent',
    });
    browser.local.before.delete('set');
    expect(browser.local.all()).toEqual({});
    expect([page.ownWalletId(), page.oldWindow()]).toEqual([null, null]);
    await page.createStoredWallet(walletRoot('new'), whileShown);
    expect(browser.local.all()[ROOT]).toEqual(walletRoot('new'));
  });

  it('does not take the state from before it for its own', async () => {
    const page = await openWindow();
    const answer = Promise.withResolvers<void>();
    browser.local.before.set('set', () => answer.promise);
    const making = page.createStoredWallet(walletRoot('new'), whileShown);
    await vi.advanceTimersByTimeAsync(0);
    await page.writeOwnState(emptyRoot);
    browser.local.before.delete('set');
    answer.resolve();
    await making;
    expect(browser.local.all()[ROOT]).toEqual(walletRoot('new'));
  });
});

describe('a removal', () => {
  it('leaves what outlives the wallet, and no state the window had asked to store', async () => {
    start(
      { [ROOT]: walletRoot('first'), logs: ['a line'], 'cat21:spend-ledger': { sats: 900 } },
      { encryptionKey: 'key', 'cat21:spent-coins': 'notes' }
    );
    const page = await openWindow();
    const asked = Promise.withResolvers<void>();
    const removing = page.removeOwnWallet(async id => {
      await asked.promise;
      const worker = await newWindow();
      await worker.removeStoredWallet(id, {
        keep: ['cat21:spend-ledger'],
        isOfSession: name => name !== 'cat21:spent-coins',
        whenLeft,
      });
    });
    await page.writeOwnState(walletRoot('first', 'dark'));
    asked.resolve();
    await removing;
    expect(browser.local.all()).toEqual({ 'cat21:spend-ledger': { sats: 900 } });
    expect(browser.session.all()).toEqual({ 'cat21:spent-coins': 'notes' });
    expect(page.oldWindow()).toBeNull();
    await page.writeOwnState(emptyRoot);
    expect(browser.local.all()[ROOT]).toEqual(emptyRoot);
  });

  it('that did not happen leaves the wallet, and stores what the window held back', async () => {
    const page = await openWindow();
    const asked = Promise.withResolvers<void>();
    const removing = page.removeOwnWallet(() => asked.promise);
    await page.writeOwnState(walletRoot('first', 'dark'));
    asked.reject(new Error('no answer'));
    await expect(removing).rejects.toThrow('no answer');
    await vi.waitFor(() => expect(browser.local.all()[ROOT]).toEqual(walletRoot('first', 'dark')));
  });

  it('counts as done when the storage says so and the answer is lost', async () => {
    const page = await openWindow();
    await page.removeOwnWallet(async id => {
      await workerRemoves(id);
      throw new Error('no answer');
    });
    expect(page.ownWalletId()).toBeNull();
  });

  it('that the storage refuses leaves the wallet with all that belongs to it', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 'one', logs: ['a line'] }, { key: 'k' });
    browser.local.before.set('remove', () => Promise.reject(new Error('IO error')));
    const before = browser.local.all();
    await expect(workerRemoves('one')).rejects.toMatchObject({ refusal: 'unknown' });
    expect(browser.local.all()).toEqual(before);
    expect(browser.session.all()).toEqual({ key: 'k' });
  });

  it('is done when only the session stays, and says so', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 'one', logs: ['a line'] }, { key: 'k' });
    const failure = new Error('IO error');
    browser.session.before.set('remove', () => Promise.reject(failure));
    await workerRemoves('one');
    expect(browser.local.all()).toEqual({});
    expect(whenLeft.mock.calls).toEqual([[failure]]);
  });

  it('is refused for a wallet that is not stored any more', async () => {
    await openWindow();
    const before = browser.local.all();
    await expect(workerRemoves('another')).rejects.toMatchObject({ refusal: 'changed' });
    await expect(workerRemoves(null)).rejects.toMatchObject({ refusal: 'changed' });
    expect(browser.local.all()).toEqual(before);
  });
});

describe('a wallet in place of the stored one', () => {
  const rest = { logs: ['a line'], 'cat21:spend-ledger': { sats: 900 } };
  function isOfSession(name: string) {
    return name === 'key';
  }
  const other = { keep: ['cat21:spend-ledger'], isOfSession, whenLeft };

  it('takes its place in one step, which empties the rest of the other one too', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 'one', ...rest }, { key: 'k', notes: 'n' });
    const page = await openWindow();
    await page.replaceStoredWallet(walletRoot('second'), {
      replacedId: 'one',
      other,
      beforeWrite: whileShown,
    });
    const id = page.ownWalletId();
    expect(id).not.toBe('one');
    expect(browser.local.all()).toEqual({
      [ROOT]: walletRoot('second'),
      [ID]: id,
      'cat21:spend-ledger': { sats: 900 },
    });
    expect(browser.local.writes).toEqual([{ [ROOT]: walletRoot('second'), [ID]: id, logs: null }]);
    expect(browser.session.all()).toEqual({ notes: 'n' });
    expect(whenLeft).not.toHaveBeenCalled();
  });

  it.each(['local', 'session'] as const)(
    'is there also when the %s rest of the other one could not be removed',
    async area => {
      start({ [ROOT]: walletRoot('first'), [ID]: 'one', ...rest }, { key: 'k', notes: 'n' });
      const page = await openWindow();
      const failure = new Error('IO error');
      browser[area].before.set('remove', () => Promise.reject(failure));
      await page.replaceStoredWallet(walletRoot('second'), {
        replacedId: 'one',
        other,
        beforeWrite: whileShown,
      });
      expect(whenLeft.mock.calls).toEqual([[failure]]);
      const now = {
        [ROOT]: walletRoot('second'),
        [ID]: page.ownWalletId(),
        'cat21:spend-ledger': { sats: 900 },
      };
      expect(browser.local.all()).toEqual({ ...now, logs: null });
      await page.assertOwnWallet();

      browser[area].before.delete('remove');
      const next = await openWindow();
      await next.removeLeft(({ key }) => (key === undefined ? [] : ['key']));
      expect(browser.local.all()).toEqual(now);
      expect(browser.session.all()).toEqual({ notes: 'n' });
    }
  );

  it('keeps what it stored itself while the rest of the other one was removed', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 'one', ...rest }, { key: 'k' });
    const page = await openWindow();
    browser.session.before.set('remove', () => browser.local.put({ logs: ['its own line'] }));
    await page.replaceStoredWallet(walletRoot('second'), {
      replacedId: 'one',
      other,
      beforeWrite: whileShown,
    });
    expect(browser.local.all()).toMatchObject({ logs: ['its own line'] });
  });

  it('keeps the rest when it is the same one', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 'one', ...rest }, { key: 'k' });
    const page = await openWindow();
    await page.replaceStoredWallet(walletRoot('again'), {
      replacedId: 'one',
      other: null,
      beforeWrite: whileShown,
    });
    const now = { [ROOT]: walletRoot('again'), [ID]: page.ownWalletId(), ...rest };
    expect(browser.local.all()).toEqual(now);
    expect(browser.session.all()).toEqual({ key: 'k' });
  });

  it('is refused when it was confirmed for another wallet', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 'one', ...rest });
    const page = await openWindow();
    const before = browser.local.all();
    await expect(
      page.replaceStoredWallet(walletRoot('second'), {
        replacedId: 'zero',
        other,
        beforeWrite: whileShown,
      })
    ).rejects.toMatchObject({ refusal: 'changed' });
    expect(browser.local.all()).toEqual(before);
  });

  it('is refused when the session of the other wallet cannot be listed', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 'one', ...rest }, { key: 'k' });
    const page = await openWindow();
    const before = browser.local.all();
    browser.session.before.set('get', () => Promise.reject(new Error('IO error')));
    await expect(
      page.replaceStoredWallet(walletRoot('second'), {
        replacedId: 'one',
        other,
        beforeWrite: whileShown,
      })
    ).rejects.toMatchObject({ refusal: 'unreadable' });
    expect(browser.local.all()).toEqual(before);
    expect(browser.session.all()).toEqual({ key: 'k' });
  });

  it('that could not be stored leaves the stored one byte for byte, with all beside it', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 'one', ...rest }, { key: 'k', notes: 'n' });
    const page = await openWindow();
    const before = JSON.stringify(browser.local.all());
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    await expect(
      page.replaceStoredWallet(walletRoot('second'), {
        replacedId: 'one',
        other,
        beforeWrite: whileShown,
      })
    ).rejects.toMatchObject({ refusal: 'silent' });
    browser.local.before.delete('set');
    expect(JSON.stringify(browser.local.all())).toBe(before);
    expect(browser.session.all()).toEqual({ key: 'k', notes: 'n' });
    expect(page.ownWalletId()).toBe('one');
    await page.assertOwnWallet();
  });

  it('that nobody could read back is not written over with the state before it', async () => {
    start({ [ROOT]: walletRoot('first'), [ID]: 'one' });
    const page = await openWindow();
    browser.local.before.set('set', () => {
      browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    });
    await expect(
      page.replaceStoredWallet(walletRoot('second'), {
        replacedId: 'one',
        other: null,
        beforeWrite: whileShown,
      })
    ).rejects.toMatchObject({ refusal: 'unknown' });
    browser.local.before.clear();
    const refused = { refusal: 'unreadable' };
    await expect(page.writeOwnState(walletRoot('first', 'dark'))).rejects.toMatchObject(refused);
    await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
    expect(browser.local.all()[ROOT]).toEqual(walletRoot('second'));
  });
});

it('asks for one lock only, and runs every step whole inside it', async () => {
  const page = await openWindow();
  const answer = Promise.withResolvers<void>();
  browser.local.before.set('set', () => answer.promise);
  const writing = page.writeOwnState(walletRoot('first', 'dark'));
  const removing = openWindow().then(other => other.removeOwnWallet(workerRemoves));
  await vi.waitFor(() => expect(browser.local.writes).toHaveLength(2));
  browser.local.before.delete('set');
  answer.resolve();
  await Promise.all([writing, removing]);
  expect(browser.local.all()).toEqual({});
  expect(new Set(locks.asked)).toEqual(new Set(['cat21-stored-wallet']));
});
