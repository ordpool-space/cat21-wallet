/**
 * @test-kind unit
 * Real:   wallet-of-window.ts, loaded once per window
 * Faked:  the browser's storage and lock manager, one of each for all windows
 * Proves: a window writes only the wallet it was opened with
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
/** The same words stored anew, under another password: the salt and the key are new. */
function restored(encryptedSecretKey: string) {
  return walletRoot(`${encryptedSecretKey}, stored again`);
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

/** What begins anew with a wallet has specs of its own (`agent-limits.new-wallet.spec.ts`). */
function nothingBeside() {
  return {};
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
const nothingFresh = { fresh: () => ({}), whenNotFresh: whenLeft };
const everything = {
  ...nothingFresh,
  keep: ['cat21:spend-ledger'],
  isOfSession: () => true,
  whenLeft,
};
async function nameOf(root: unknown) {
  return (await newWindow()).walletIdOf(root);
}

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
        await expect(
          page.createStoredWallet(state, whileShown, nothingBeside)
        ).rejects.toMatchObject(refused);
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

  it.each(['loaded', 'failed', 'damaged'] as const)(
    'can end late as %s, and not be late again',
    async is => {
      vi.useFakeTimers();
      const page = await newWindow();
      const step = Promise.withResolvers<void>();
      void page.untilLate(step.promise);
      await vi.advanceTimersByTimeAsync(4_000);
      page.endStart(is);
      void page.untilLate(step.promise);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(page.stateAtStart()).toBe(is);
    }
  );

  it('is not late when a step answers in time', async () => {
    vi.useFakeTimers();
    const page = await newWindow();
    const step = Promise.withResolvers<string>();
    const done = page.untilLate(step.promise);
    await vi.advanceTimersByTimeAsync(3_999);
    step.resolve('the answer');
    expect(await done).toBe('the answer');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(page.stateAtStart()).toBe('reading');
  });
});

describe('the name of the stored wallet', () => {
  it('is read from the state, which stays as it is', async () => {
    const before = browser.local.all();
    const page = await openWindow();
    expect(page.ownWalletId()).toBe(page.walletIdOf(before[ROOT]));
    expect(browser.local.writes).toEqual([]);
  });

  it('goes with the wallet', async () => {
    const page = await openWindow();
    await page.removeOwnWallet(workerRemoves);
    expect(browser.local.all()).toEqual({});
    expect(page.ownWalletId()).toBeNull();
    expect(page.oldWindow()).toBeNull();
  });

  it('is none for settings alone', async () => {
    start({ [ROOT]: emptyRoot });
    const page = await openWindow();
    expect(page.ownWalletId()).toBeNull();
    expect(browser.local.writes).toEqual([]);
  });

  it('is another one for the same Secret Key restored', async () => {
    const page = await openWindow();
    const before = page.ownWalletId();
    await page.removeOwnWallet(workerRemoves);
    await page.createStoredWallet(restored('first'), whileShown, nothingBeside);
    expect(page.ownWalletId()).toEqual(expect.any(String));
    expect(page.ownWalletId()).not.toBe(before);
    expect(browser.local.all()).toEqual({ [ROOT]: restored('first') });
    expect(page.oldWindow()).toBeNull();
  });
});

const first = walletRoot('first');
/** Its encrypted Secret Key is missing, so nobody can name it. */
const keyless = {
  ...first.softwareKeys,
  entities: { e87a850b: { type: 'software', id: 'e87a850b' } },
};
/** The states another window can store beside the one this window was opened with. */
const nextStates: [string, unknown, boolean][] = [
  ['its other settings', walletRoot('first', 'dark'), true],
  ['its corrected fingerprint', withFingerprint(first, '73c5da0a'), true],
  [
    'the same key with another salt',
    { ...first, softwareKeys: { ...first.softwareKeys, salt: 'another salt' } },
    false,
  ],
  [
    'another key with the same salt',
    {
      ...first,
      softwareKeys: { ...walletRoot('other').softwareKeys, salt: first.softwareKeys.salt },
    },
    false,
  ],
  ['the same words with a new password', restored('first'), false],
];

describe('a storage that does not answer an open window', () => {
  it('leaves it with its wallet, and lets it go on once it answers', async () => {
    const page = await openWindow();
    const own = page.ownWalletId();
    browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    const refused = { refusal: 'unreadable' };
    await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
    await expect(page.whileOwnWallet(() => Promise.resolve())).rejects.toMatchObject(refused);
    await expect(page.writeOwnState(walletRoot('first', 'dark'))).rejects.toMatchObject(refused);
    expect([page.oldWindow(), page.hasLostWallet(), page.ownWalletId()]).toEqual([
      null,
      false,
      own,
    ]);
    browser.local.before.delete('get');
    await page.writeOwnState(walletRoot('first', 'dark'));
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('first', 'dark') });
  });
});

describe('what another window stores', () => {
  it.each(
    nextStates.flatMap(([name, root, isSame]) =>
      [true, false].map(isTold => ({ name, root, isSame, isTold }))
    )
  )('is the own wallet: $isSame, for $name, told: $isTold', async ({ root, isSame, isTold }) => {
    const page = await openWindow();
    if (!isTold) browser.stopTelling();
    await browser.local.put({ [ROOT]: root });
    if (isTold) expect(page.oldWindow()).toBe(isSame ? null : 'changed');
    if (isSame) {
      await page.assertOwnWallet();
      await page.writeOwnState(walletRoot('first', 'dark'));
      expect(page.oldWindow()).toBeNull();
      expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('first', 'dark') });
      return;
    }
    const refused = { refusal: 'changed' };
    await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
    await expect(page.writeOwnState(walletRoot('first', 'dark'))).rejects.toMatchObject(refused);
    expect(page.oldWindow()).toBe('changed');
    expect(browser.local.all()).toEqual({ [ROOT]: root });
  });

  it.each([
    ['another wallet', walletRoot('second'), 'changed'],
    ['settings alone', emptyRoot, 'removed'],
    ['a wallet nobody can name', { ...first, softwareKeys: { ids: ['a'] } }, 'changed'],
  ])(
    'makes the window old for good, also when its own comes back after %s',
    async (_, root, is) => {
      const page = await openWindow();
      const told = vi.fn<() => void>();
      page.subscribeToOldWindow(told);
      await browser.local.put({ [ROOT]: walletRoot('first', 'dark') });
      expect(page.oldWindow()).toBeNull();
      await browser.local.put({ [ROOT]: root });
      expect(page.oldWindow()).toBe(is);
      await browser.local.put({ [ROOT]: first });
      const refused = { refusal: 'changed' };
      await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
      await expect(page.whileOwnWallet(() => Promise.resolve())).rejects.toMatchObject(refused);
      await expect(page.writeOwnState(walletRoot('first', 'dark'))).rejects.toMatchObject(refused);
      expect([page.oldWindow(), page.ownWalletId()]).toEqual([is, undefined]);
      expect(told).toHaveBeenCalledTimes(1);
      expect(browser.local.all()).toEqual({ [ROOT]: first });
    }
  );
});

describe('the own new wallet of a window', () => {
  it('is its own as soon as the browser tells of it', async () => {
    const page = await openWindow();
    const old = vi.fn<() => void>();
    page.subscribeToOldWindow(old);
    // Whatever the window is told of its own step comes while that step still runs.
    browser.local.before.set('set', () => {
      expect(page.ownWalletId()).toBe(page.walletIdOf(walletRoot('second')));
    });
    await page.replaceStoredWallet(walletRoot('second'), {
      replacedId: page.walletIdOf(first) ?? '',
      other: null,
      beforeWrite: whileShown,
    });
    browser.local.before.delete('set');
    expect(old).not.toHaveBeenCalled();
    await page.writeOwnState(walletRoot('second', 'dark'));
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('second', 'dark') });
    await browser.local.put({ [ROOT]: first });
    expect(page.oldWindow()).toBe('changed');
  });

  it.each([
    ['in place of another one', first, walletRoot('first', 'dark')],
    ['where none was', emptyRoot, { ...emptyRoot, settings: { theme: 'dark' } }],
  ])('stays its own when an earlier write is told late: %s', async (_, stored, earlier) => {
    start({ [ROOT]: stored });
    const page = await openWindow();
    browser.local.before.set('set', () => browser.local.put({ [ROOT]: earlier }));
    const next = walletRoot('second');
    const { ownWalletId } = page;
    if (stored === first)
      await page.replaceStoredWallet(next, {
        replacedId: ownWalletId() ?? '',
        other: null,
        beforeWrite: whileShown,
      });
    else await page.createStoredWallet(next, whileShown, nothingBeside);
    expect([page.oldWindow(), ownWalletId()]).toEqual([null, page.walletIdOf(next)]);
    expect(browser.local.all()).toEqual({ [ROOT]: next });
  });

  it('is not taken when nobody can name it', async () => {
    const page = await openWindow();
    const refused = { refusal: 'unreadable' };
    const nameless = { ...first, softwareKeys: keyless };
    const replacing = page.replaceStoredWallet(nameless, {
      replacedId: page.ownWalletId() ?? '',
      other: null,
      beforeWrite: whileShown,
    });
    await expect(replacing).rejects.toMatchObject(refused);
    await expect(page.writeOwnState(nameless)).rejects.toMatchObject(refused);
    expect(browser.local.writes).toEqual([]);
    await page.assertOwnWallet();
  });

  it('comes by its own step only, not with a state', async () => {
    const page = await openWindow();
    await expect(page.writeOwnState(walletRoot('second'))).rejects.toMatchObject({
      refusal: 'changed',
    });
    expect(browser.local.all()).toEqual({ [ROOT]: first });
    await page.assertOwnWallet();
  });
});

describe('a stored wallet nobody can name', () => {
  const [id] = first.softwareKeys.ids;
  const [stored] = Object.values(first.softwareKeys.entities);
  function withKeys(change: object, salt: unknown = first.softwareKeys.salt) {
    const key = { ...stored, ...change };
    return { ...first, softwareKeys: { ids: [id], entities: { [id]: key }, salt } };
  }
  const ledger = { wallets: { ids: ['a'], entities: { a: { type: 'ledger' } } } };
  const older = { ids: ['default'], entities: { default: { type: 'software', salt: 'salt' } } };
  const damages: [string, unknown][] = [
    ['the salt in the key is no text', withKeys({ salt: 7 })],
    ['the salt is no text', withKeys({}, 7)],
    ['the key is missing', withKeys({ encryptedSecretKey: undefined })],
    ['the key is no text', withKeys({ encryptedSecretKey: { a: 1 } })],
    ['the key and the salt are no text', withKeys({ encryptedSecretKey: null }, null)],
    ['the keys are no list', { ...first, softwareKeys: 'no keys' }],
    [
      'a software wallet has no key',
      {
        softwareKeys: { ids: [], entities: {} },
        wallets: { ids: [id], entities: { [id]: { type: 'software' } } },
      },
    ],
    ['the key of an older layout is missing', { keys: older }],
    ['the text of the first version has none', JSON.stringify({ keys: JSON.stringify(older) })],
  ];

  it.each(damages)('stops the start of a window, and is not written over: %s', async (_, root) => {
    start({ [ROOT]: root });
    const page = await newWindow();
    await expect(page.openStoredWallet()).rejects.toMatchObject({ refusal: 'unreadable' });
    page.endStart('loaded');
    const refused = { refusal: 'unreadable' };
    await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
    for (const state of [root, first, ledger, emptyRoot])
      await expect(page.writeOwnState(state)).rejects.toMatchObject(refused);
    await expect(page.createStoredWallet(first, whileShown, nothingBeside)).rejects.toMatchObject(
      refused
    );
    await expect(workerRemoves(page.walletIdOf(root))).rejects.toMatchObject({
      refusal: 'changed',
    });
    expect(await page.storedWalletId()).toBeNull();
    expect(browser.local.all()).toEqual({ [ROOT]: root });
  });

  it.each(
    damages.flatMap(([damage, root]) =>
      [first, ledger].flatMap(own => [true, false].map(isTold => ({ damage, root, own, isTold })))
    )
  )('is not the own one of a window, told: $isTold, $damage', async ({ root, own, isTold }) => {
    start({ [ROOT]: own });
    const page = await openWindow();
    if (!isTold) browser.stopTelling();
    await browser.local.put({ [ROOT]: root });
    const before = browser.local.all();
    expect(page.oldWindow()).toBe(isTold ? 'changed' : null);
    const refused = { refusal: isTold ? 'changed' : 'unreadable' };
    await expect(page.assertOwnWallet()).rejects.toMatchObject(refused);
    await expect(page.writeOwnState(own)).rejects.toMatchObject(refused);
    await expect(page.whileOwnWallet(() => Promise.resolve())).rejects.toMatchObject(refused);
    expect(browser.local.all()).toEqual(before);
  });

  const { salt: _salt, ...withoutSalt } = first.softwareKeys;
  const saltless = [
    ['no salt', withoutSalt],
    ['nothing as its salt', { ...withoutSalt, salt: null }],
    ['an empty salt', { ...withoutSalt, salt: '' }],
  ] as const;

  it.each(saltless)(
    'is not one whose key was stored with %s, which the password alone opens',
    async (_, softwareKeys) => {
      const root = { ...first, softwareKeys };
      start({ [ROOT]: root });
      const page = await openWindow();
      const next = { ...root, settings: { theme: 'dark' } };
      await page.writeOwnState(next);
      expect(browser.local.all()).toEqual({ [ROOT]: next });
      await browser.local.put({ [ROOT]: first });
      expect(page.oldWindow()).toBe('changed');
    }
  );

  it.each(saltless)(
    'is not one with %s: it is the same one with each of them, and another key is another one',
    async (_, softwareKeys) => {
      const root = { ...first, softwareKeys };
      start({ [ROOT]: root });
      const page = await openWindow();
      const name = page.ownWalletId();
      for (const [, same] of saltless) {
        await browser.local.put({ [ROOT]: { ...first, softwareKeys: same } });
        await page.assertOwnWallet();
        expect([page.oldWindow(), page.walletIdOf({ softwareKeys: same })]).toEqual([null, name]);
      }
      const { entities } = walletRoot('second').softwareKeys;
      await browser.local.put({
        [ROOT]: { ...first, softwareKeys: { ...softwareKeys, entities } },
      });
      expect(page.oldWindow()).toBe('changed');
      await expect(page.assertOwnWallet()).rejects.toMatchObject({ refusal: 'changed' });
    }
  );

  it('is told from a Ledger, which has a name without a key', async () => {
    start({ [ROOT]: ledger });
    const page = await openWindow();
    expect(page.ownWalletId()).toEqual(expect.any(String));
    // The names alone would not tell the two apart.
    const bare = withKeys({ encryptedSecretKey: null }, null);
    expect(page.walletIdOf(bare)).toBe(page.ownWalletId());
    await browser.local.put({ [ROOT]: bare });
    expect(page.oldWindow()).toBe('changed');
  });
});

describe('a damaged wallet', () => {
  const { softwareKeys: _softwareKeys, _persist, ...others } = first;
  const damaged = { ...others, softwareKeys: keyless, _persist };
  async function workerRemovesDamaged() {
    const worker = await newWindow();
    await worker.removeStoredWallet(worker.DAMAGED, everything);
  }

  it('is told apart when a window starts, and can be removed', async () => {
    start({ [ROOT]: damaged, logs: ['a line'], 'cat21:spend-ledger': { sats: 9 } });
    const page = await newWindow();
    await expect(page.openStoredWallet()).rejects.toBeInstanceOf(page.DamagedWalletError);
    await workerRemovesDamaged();
    expect(browser.local.all()).toEqual({ 'cat21:spend-ledger': { sats: 9 } });
  });

  const unversioned = { ...others, softwareKeys: damaged.softwareKeys };
  it.each([
    ['a newer layout', { ...damaged, _persist: { ..._persist, version: 4 } }],
    ['a newer layout with its key elsewhere', { ...unversioned, _persist: { version: 4 } }],
    ['an older layout', { ...damaged, _persist: { ..._persist, version: 2 } }],
    ['no version', unversioned],
    ['a version that is no number', { ...damaged, _persist: { version: '3' } }],
    ['the text of the first version', JSON.stringify(damaged)],
    ['text nobody can read', 'not a state'],
  ])('is not one nobody can name in a state of %s', async (_, root) => {
    start({ [ROOT]: root });
    const page = await newWindow();
    const opened = await page.openStoredWallet().catch((error: unknown) => error);
    expect(opened).toMatchObject({ refusal: 'unreadable' });
    expect(opened).not.toBeInstanceOf(page.DamagedWalletError);
    await expect(workerRemovesDamaged()).rejects.toMatchObject({ refusal: 'changed' });
    expect(browser.local.all()).toEqual({ [ROOT]: root });
  });

  it.each([
    ['a wallet', first],
    [
      'a Ledger',
      { ...others, wallets: { ids: ['a'], entities: { a: { type: 'ledger' } } }, _persist },
    ],
    [
      'a Ledger among the keys, where the older layouts had it',
      {
        ...others,
        softwareKeys: { ids: ['a'], entities: { a: { type: 'ledger', id: 'a', publicKeys: [] } } },
        _persist,
      },
    ],
    ['settings only', emptyRoot],
    ['nothing', undefined],
  ])('is not what opens: %s', async (_, root) => {
    start(root === undefined ? {} : { [ROOT]: root });
    await openWindow();
    const was = browser.local.all();
    await expect(workerRemovesDamaged()).rejects.toMatchObject({ refusal: 'changed' });
    expect(browser.local.all()).toEqual(was);
  });
});

describe('two windows of the same wallet', () => {
  it('are both not old when one corrects its fingerprint, however slow the storage is', async () => {
    const known = withFingerprint(walletRoot('first'), '73c5da0a');
    const [one, two] = [await openWindow(), await openWindow()];
    vi.useFakeTimers();
    function slow() {
      return new Promise<void>(resolve => setTimeout(resolve, 30_000));
    }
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
      await other.createStoredWallet(walletRoot('second'), whileShown, nothingBeside);
    },
  ],
  [
    'stored the same wallet again',
    'removed',
    async () => {
      const other = await openWindow();
      await other.removeOwnWallet(workerRemoves);
      await other.createStoredWallet(restored('first'), whileShown, nothingBeside);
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
    await expect(
      page.createStoredWallet(walletRoot('third'), whileShown, nothingBeside)
    ).rejects.toMatchObject(refusal);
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
    const { [ROOT]: root } = browser.local.all();
    expect(page.ownWalletId()).toBe(page.walletIdOf(root));
    if (root === undefined) return;
    const next = Object.assign({}, root, { settings: { theme: 'dark' } });
    await page.writeOwnState(next);
    await page.assertOwnWallet();
    expect(browser.local.all()).toEqual({ [ROOT]: next });
  });
});

describe('a window that was opened before there was a wallet', () => {
  beforeEach(() => start());

  it('leaves the wallet another one made', async () => {
    const page = await openWindow();
    await (await openWindow()).createStoredWallet(walletRoot('second'), whileShown, nothingBeside);
    const before = browser.local.all();
    expect(page.oldWindow()).toBe('changed');
    await expect(page.writeOwnState(emptyRoot)).rejects.toMatchObject({ refusal: 'changed' });
    await expect(
      page.createStoredWallet(walletRoot('mine'), whileShown, nothingBeside)
    ).rejects.toMatchObject({
      refusal: 'changed',
    });
    expect(browser.local.all()).toEqual(before);
  });

  it('leaves the wallet another one made, also when the browser did not tell it', async () => {
    const page = await openWindow();
    browser.stopTelling();
    await (await openWindow()).createStoredWallet(walletRoot('second'), whileShown, nothingBeside);
    const before = browser.local.all();
    expect(page.oldWindow()).toBeNull();
    await expect(
      page.createStoredWallet(walletRoot('mine'), whileShown, nothingBeside)
    ).rejects.toMatchObject({ refusal: 'changed' });
    expect(browser.local.all()).toEqual(before);
    expect(page.oldWindow()).toBe('changed');
  });

  it('stores its settings, and then a wallet that is its own', async () => {
    const page = await openWindow();
    await page.writeOwnState(emptyRoot);
    expect(browser.local.all()).toEqual({ [ROOT]: emptyRoot });
    await page.createStoredWallet(walletRoot('mine'), whileShown, nothingBeside);
    expect(page.ownWalletId()).toBe(page.walletIdOf(walletRoot('mine')));
    expect(browser.local.writes.at(-1)).toEqual({ [ROOT]: walletRoot('mine') });
    await page.writeOwnState(walletRoot('mine', 'dark'));
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('mine', 'dark') });
  });

  it('has none of its own when the first Ledger could not be stored, and can store it later', async () => {
    const ledger = { ...emptyRoot, wallets: { ids: ['a'], entities: { a: { type: 'ledger' } } } };
    start({ [ROOT]: emptyRoot });
    const page = await openWindow();
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    await expect(page.writeOwnState(ledger)).rejects.toThrow('QUOTA_BYTES');
    browser.local.before.delete('set');
    expect(page.ownWalletId()).toBeNull();
    await page.writeOwnState(ledger);
    expect(browser.local.all()).toEqual({ [ROOT]: ledger });
    expect(page.oldWindow()).toBeNull();
    // From here on a storage without a wallet is one that lost it.
    await browser.local.put({ [ROOT]: emptyRoot });
    expect(page.oldWindow()).toBe('removed');
  });

  it('has a first Ledger for its own in the step that stores it', async () => {
    const page = await openWindow();
    const ledger = { wallets: { ids: ['a'], entities: { a: { type: 'ledger' } } } };
    await page.writeOwnState(ledger);
    expect(browser.local.writes).toEqual([{ [ROOT]: ledger }]);
    expect(page.ownWalletId()).toBe(page.walletIdOf(ledger));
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
    await browser.local.put({ [ROOT]: walletRoot('second') });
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
    expect(browser.local.all()).toEqual({ [ROOT]: walletRoot('second') });
  });
});

describe('a storage that cannot be read', () => {
  async function expectNothingWritten(page: Awaited<ReturnType<typeof newWindow>>) {
    const before = browser.local.all();
    await expect(page.writeOwnState(emptyRoot)).rejects.toMatchObject({ refusal: 'unreadable' });
    await expect(
      page.createStoredWallet(walletRoot('new'), whileShown, nothingBeside)
    ).rejects.toMatchObject({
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

  it('answers late: the window says so meanwhile, and writes nothing until it is opened', async () => {
    vi.useFakeTimers();
    const page = await newWindow();
    const answer = Promise.withResolvers<void>();
    browser.local.before.set('get', () => answer.promise);
    const opening = page.openStoredWallet();
    await vi.advanceTimersByTimeAsync(3_999);
    expect(page.stateAtStart()).toBe('reading');
    await vi.advanceTimersByTimeAsync(1);
    expect(page.stateAtStart()).toBe('late');
    browser.local.before.delete('get');
    await expect(page.writeOwnState(emptyRoot)).rejects.toMatchObject({ refusal: 'unreadable' });

    answer.resolve();
    expect(await opening).toEqual(walletRoot('first'));
    expect(page.stateAtStart()).toBe('late');
    const was = browser.local.all();
    const refused = { refusal: 'unreadable' };
    await expect(page.writeOwnState(walletRoot('first', 'dark'))).rejects.toMatchObject(refused);
    await expect(
      page.createStoredWallet(walletRoot('new'), whileShown, nothingBeside)
    ).rejects.toMatchObject(refused);
    expect(browser.local.all()).toEqual(was);

    page.endStart('loaded');
    await page.writeOwnState(walletRoot('first', 'dark'));
    expect(browser.local.all()[ROOT]).toEqual(walletRoot('first', 'dark'));
  });

  it('never answers: the window stays late, and writes nothing', async () => {
    vi.useFakeTimers();
    const page = await newWindow();
    browser.local.before.set('get', () => new Promise(() => undefined));
    void page.openStoredWallet();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(page.stateAtStart()).toBe('late');
    const before = browser.local.all();
    await expect(page.writeOwnState(emptyRoot)).rejects.toMatchObject({ refusal: 'unreadable' });
    const making = expect(
      page.createStoredWallet(walletRoot('new'), whileShown, nothingBeside)
    ).rejects.toMatchObject({ refusal: 'silent' });
    await vi.advanceTimersByTimeAsync(10_000);
    await making;
    expect(browser.local.writes).toEqual([]);
    expect(browser.local.all()).toEqual(before);
  });

  it('has a state nobody can read: the window writes none over it', async () => {
    start({ [ROOT]: 'not a state' });
    const page = await newWindow();
    await expect(page.openStoredWallet()).rejects.toMatchObject({ refusal: 'unreadable' });
    await expectNothingWritten(page);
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
      page.createStoredWallet(walletRoot('new'), whileShown, nothingBeside)
    ).rejects.toMatchObject({
      refusal: 'silent',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await making;
    held.resolve();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(browser.local.writes).toEqual([]);
    expect(page.ownWalletId()).toBeNull();
    await page.createStoredWallet(walletRoot('new'), whileShown, nothingBeside);
    expect(browser.local.all()[ROOT]).toEqual(walletRoot('new'));
  });

  it('says that nobody knows when the write itself does not end, and writes nothing after', async () => {
    const page = await openWindow();
    const answer = Promise.withResolvers<void>();
    browser.local.before.set('set', () => answer.promise);
    const making = expect(
      page.createStoredWallet(walletRoot('new'), whileShown, nothingBeside)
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
    await expect(
      page.createStoredWallet(walletRoot('new'), whileShown, nothingBeside)
    ).rejects.toMatchObject({
      refusal: 'silent',
    });
    browser.local.before.delete('set');
    expect(browser.local.all()).toEqual({});
    expect([page.ownWalletId(), page.oldWindow()]).toEqual([null, null]);
    await page.createStoredWallet(walletRoot('new'), whileShown, nothingBeside);
    expect(browser.local.all()[ROOT]).toEqual(walletRoot('new'));
  });

  it('does not take the state from before it for its own', async () => {
    const page = await openWindow();
    const answer = Promise.withResolvers<void>();
    browser.local.before.set('set', () => answer.promise);
    const making = page.createStoredWallet(walletRoot('new'), whileShown, nothingBeside);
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
        ...nothingFresh,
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
    start({ [ROOT]: walletRoot('first'), logs: ['a line'] }, { key: 'k' });
    browser.local.before.set('remove', () => Promise.reject(new Error('IO error')));
    const before = browser.local.all();
    await expect(workerRemoves(await nameOf(walletRoot('first')))).rejects.toMatchObject({
      refusal: 'unknown',
    });
    expect(browser.local.all()).toEqual(before);
    expect(browser.session.all()).toEqual({ key: 'k' });
  });

  it('is done when only the session stays, and says so', async () => {
    start({ [ROOT]: walletRoot('first'), logs: ['a line'] }, { key: 'k' });
    const failure = new Error('IO error');
    browser.session.before.set('remove', () => Promise.reject(failure));
    await workerRemoves(await nameOf(walletRoot('first')));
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

  it('does not count as done when a wallet is stored after it', async () => {
    const page = await openWindow();
    const another = walletRoot('second');
    // The removal reads what is stored, what goes with it, and then whether it is gone.
    let reads = 0;
    browser.local.before.set('get', async () => {
      reads += 1;
      if (reads === 3) await browser.local.put({ [ROOT]: another });
    });
    await expect(workerRemoves(page.ownWalletId() ?? null)).rejects.toMatchObject({
      refusal: 'unknown',
    });
    expect(reads).toBe(3);
    expect(browser.local.all()).toEqual({ [ROOT]: another });
  });
});

describe('a wallet in place of the stored one', () => {
  const rest = { logs: ['a line'], 'cat21:spend-ledger': { sats: 900 } };
  function isOfSession(name: string) {
    return name === 'key';
  }
  const other = { ...nothingFresh, keep: ['cat21:spend-ledger'], isOfSession, whenLeft };

  it('takes its place in one step, which empties the rest of the other one too', async () => {
    start({ [ROOT]: walletRoot('first'), ...rest }, { key: 'k', notes: 'n' });
    const page = await openWindow();
    await page.replaceStoredWallet(walletRoot('second'), {
      replacedId: page.ownWalletId() ?? '',
      other,
      beforeWrite: whileShown,
    });
    expect(page.ownWalletId()).toBe(page.walletIdOf(walletRoot('second')));
    expect(browser.local.all()).toEqual({
      [ROOT]: walletRoot('second'),
      'cat21:spend-ledger': { sats: 900 },
    });
    expect(browser.local.writes).toEqual([{ [ROOT]: walletRoot('second'), logs: null }]);
    expect(browser.session.all()).toEqual({ notes: 'n' });
    expect(whenLeft).not.toHaveBeenCalled();
  });

  it.each(['local', 'session'] as const)(
    'is there also when the %s rest of the other one could not be removed',
    async area => {
      start({ [ROOT]: walletRoot('first'), ...rest }, { key: 'k', notes: 'n' });
      const page = await openWindow();
      const failure = new Error('IO error');
      browser[area].before.set('remove', () => Promise.reject(failure));
      await page.replaceStoredWallet(walletRoot('second'), {
        replacedId: page.ownWalletId() ?? '',
        other,
        beforeWrite: whileShown,
      });
      expect(whenLeft.mock.calls).toEqual([[failure]]);
      const now = {
        [ROOT]: walletRoot('second'),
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
    start({ [ROOT]: walletRoot('first'), ...rest }, { key: 'k' });
    const page = await openWindow();
    browser.session.before.set('remove', () => browser.local.put({ logs: ['its own line'] }));
    await page.replaceStoredWallet(walletRoot('second'), {
      replacedId: page.ownWalletId() ?? '',
      other,
      beforeWrite: whileShown,
    });
    expect(browser.local.all()).toMatchObject({ logs: ['its own line'] });
  });

  it('keeps the rest when it is the same one', async () => {
    start({ [ROOT]: walletRoot('first'), ...rest }, { key: 'k' });
    const page = await openWindow();
    await page.replaceStoredWallet(walletRoot('again'), {
      replacedId: page.ownWalletId() ?? '',
      other: null,
      beforeWrite: whileShown,
    });
    const now = { [ROOT]: walletRoot('again'), ...rest };
    expect(browser.local.all()).toEqual(now);
    expect(browser.session.all()).toEqual({ key: 'k' });
  });

  it('is refused when it was confirmed for another wallet', async () => {
    start({ [ROOT]: walletRoot('first'), ...rest });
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
    start({ [ROOT]: walletRoot('first'), ...rest }, { key: 'k' });
    const page = await openWindow();
    const before = browser.local.all();
    browser.session.before.set('get', () => Promise.reject(new Error('IO error')));
    await expect(
      page.replaceStoredWallet(walletRoot('second'), {
        replacedId: page.ownWalletId() ?? '',
        other,
        beforeWrite: whileShown,
      })
    ).rejects.toMatchObject({ refusal: 'unreadable' });
    expect(browser.local.all()).toEqual(before);
    expect(browser.session.all()).toEqual({ key: 'k' });
  });

  it('that could not be stored leaves the stored one byte for byte, with all beside it', async () => {
    start({ [ROOT]: walletRoot('first'), ...rest }, { key: 'k', notes: 'n' });
    const page = await openWindow();
    const before = JSON.stringify(browser.local.all());
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    await expect(
      page.replaceStoredWallet(walletRoot('second'), {
        replacedId: page.ownWalletId() ?? '',
        other,
        beforeWrite: whileShown,
      })
    ).rejects.toMatchObject({ refusal: 'silent' });
    browser.local.before.delete('set');
    expect(JSON.stringify(browser.local.all())).toBe(before);
    expect(browser.session.all()).toEqual({ key: 'k', notes: 'n' });
    expect(page.ownWalletId()).toBe(page.walletIdOf(walletRoot('first')));
    await page.assertOwnWallet();
  });

  it('that nobody could read back is not written over with the state before it', async () => {
    start({ [ROOT]: walletRoot('first') });
    const page = await openWindow();
    browser.local.before.set('set', () => {
      browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    });
    await expect(
      page.replaceStoredWallet(walletRoot('second'), {
        replacedId: page.ownWalletId() ?? '',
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
  await vi.waitFor(() => expect(browser.local.writes).toHaveLength(1));
  browser.local.before.delete('set');
  answer.resolve();
  await Promise.all([writing, removing]);
  expect(browser.local.all()).toEqual({});
  expect(new Set(locks.asked)).toEqual(new Set(['cat21-stored-wallet']));
});
