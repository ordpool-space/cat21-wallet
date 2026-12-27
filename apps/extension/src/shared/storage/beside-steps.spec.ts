/**
 * @test-kind unit
 * Real:   wallet-of-window.ts
 * Faked:  the browser's storage and lock manager, and what lies beside the wallet
 * Proves: when each step calls what lies beside the wallet, and what a refusal there stops
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Beside } from './wallet-of-window';

const ROOT = 'persist:root';
function walletRoot(encryptedSecretKey: string) {
  const key = { type: 'software', id: 'e87a850b', encryptedSecretKey };
  return { softwareKeys: { ids: [key.id], entities: { [key.id]: key }, salt: 'a salt' } };
}
const A = walletRoot('A');
const B = walletRoot('B');
const ledger = { wallets: { ids: ['x'], entities: { x: { type: 'ledger' } } } };

let browser: ReturnType<typeof browserStorage>;
let calls: string[];
let notDone: unknown[];

/** What is stored at that moment, by its key. */
function storedNow() {
  const text = JSON.stringify(browser.local.all()[ROOT]) ?? 'none';
  return /"encryptedSecretKey":"(\w+)"/u.exec(text)?.[1] ?? (text === 'none' ? 'none' : 'ledger');
}
function note(call: string) {
  calls.push(`${call} while stored: ${storedNow()}`);
}
const beside: Beside = {
  beforeStoring() {
    note('before storing');
    return Promise.resolve({ notes: 'of this step' });
  },
  afterStoring() {
    note('after storing');
    return Promise.resolve();
  },
  notStored() {
    note('not stored');
    return Promise.resolve();
  },
  beforeRemoval() {
    note('before the removal');
    return Promise.resolve({});
  },
  afterRemoval() {
    note('after the removal');
    return Promise.resolve();
  },
  notRemoved() {
    note('not removed');
    return Promise.resolve();
  },
  whenNotDone: cause => void notDone.push(cause),
};
const refusing: Beside = {
  ...beside,
  beforeStoring: () => Promise.reject(new Error('refused')),
  beforeRemoval: () => Promise.reject(new Error('refused')),
};
const removal = {
  keep: ['notes'],
  isOfSession: () => true,
  fresh: () => ({ limits: 'fresh' }),
  whenNotFresh: () => undefined,
  whenLeft: () => undefined,
};
function whileShown() {
  return undefined;
}

async function openWindow() {
  vi.resetModules();
  const page = await import('./wallet-of-window');
  await page.openStoredWallet();
  page.endStart('loaded');
  return page;
}
type Page = Awaited<ReturnType<typeof openWindow>>;

const steps = {
  'a new wallet': {
    stored: undefined,
    run: (page: Page, with_: Beside, shown = whileShown) =>
      page.createStoredWallet(B, shown, removal.fresh, with_),
    calls: ['before storing while stored: none', 'after storing while stored: B'],
    takenBack: 'not stored while stored: none',
    endsUnlock: false,
    leaves: { [ROOT]: B, limits: 'fresh', notes: 'of this step' },
  },
  'another wallet in place of the stored one': {
    stored: A,
    run: (page: Page, with_: Beside, shown = whileShown) =>
      page.replaceStoredWallet(B, {
        replacedId: page.ownWalletId() ?? '',
        other: removal,
        beforeWrite: shown,
        beside: with_,
      }),
    calls: ['before storing while stored: A', 'after storing while stored: B'],
    takenBack: 'not stored while stored: A',
    endsUnlock: true,
    leaves: { [ROOT]: B, limits: 'fresh', notes: 'of this step' },
  },
  'a new password': {
    stored: A,
    run: (page: Page, with_: Beside, shown = whileShown) =>
      page.replaceStoredWallet(B, {
        replacedId: page.ownWalletId() ?? '',
        other: null,
        beforeWrite: shown,
        beside: with_,
      }),
    calls: ['before storing while stored: A', 'after storing while stored: B'],
    takenBack: 'not stored while stored: A',
    endsUnlock: false,
    leaves: { [ROOT]: B, notes: 'of this step' },
  },
  'the first state with a wallet': {
    stored: undefined,
    run: (page: Page, with_: Beside) => page.writeOwnState(ledger, with_),
    calls: ['before storing while stored: none', 'after storing while stored: ledger'],
    takenBack: 'not stored while stored: none',
    endsUnlock: false,
    leaves: { [ROOT]: ledger, notes: 'of this step' },
  },
  'a removal': {
    stored: A,
    run: (page: Page, with_: Beside) =>
      page.removeStoredWallet(page.ownWalletId() ?? '', removal, with_),
    calls: ['before the removal while stored: A', 'after the removal while stored: none'],
    takenBack: 'not removed while stored: A',
    endsUnlock: true,
    leaves: { limits: 'fresh' },
  },
};

function start(root: unknown) {
  browser = browserStorage({ local: root === undefined ? {} : { [ROOT]: root } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
}

beforeEach(() => {
  calls = [];
  notDone = [];
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
});
afterEach(() => vi.unstubAllGlobals());

describe.each(Object.entries(steps))('%s', (_name, step) => {
  it('is announced before, and told once it is read back', async () => {
    start(step.stored);
    await step.run(await openWindow(), beside);
    expect(calls).toEqual(step.calls);
    expect(browser.local.all()).toEqual(step.leaves);
  });

  it('changes nothing when it is refused, and says so, as part of it may be done', async () => {
    start(step.stored);
    const before = browser.local.all();
    await expect(step.run(await openWindow(), refusing)).rejects.toThrow('refused');
    expect(calls).toEqual([step.takenBack]);
    expect(browser.local.writes).toEqual([]);
    expect(browser.local.all()).toEqual(before);
  });

  it('is told as not done when the storage refuses it', async () => {
    start(step.stored);
    const before = browser.local.all();
    const page = await openWindow();
    for (const call of ['set', 'remove'] as const)
      browser.local.before.set(call, () => Promise.reject(new Error('IO error')));
    await expect(step.run(page, beside)).rejects.toThrow();
    expect(calls).toEqual([step.calls[0], step.takenBack]);
    expect(browser.local.all()).toEqual(before);
  });

  it('is told as neither when it fails and another wallet is stored by then', async () => {
    start(step.stored);
    const page = await openWindow();
    for (const call of ['set', 'remove'] as const) {
      browser.local.before.set(call, async () => {
        await browser.local.put({ [ROOT]: walletRoot('C') });
        throw new Error('IO error');
      });
    }
    await expect(step.run(page, beside)).rejects.toThrow();
    expect(calls).toEqual(step.calls.slice(0, 1));
  });

  it('is told as neither when nobody can say what is stored', async () => {
    start(step.stored);
    const page = await openWindow();
    for (const call of ['set', 'remove'] as const) {
      browser.local.before.set(call, () => {
        browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
        return Promise.reject(new Error('IO error'));
      });
    }
    await expect(step.run(page, beside)).rejects.toThrow();
    expect(calls).toEqual(step.calls.slice(0, 1));
  });

  it.each([
    ['fails', () => Promise.reject(new Error('afterwards'))],
    ['never answers', () => new Promise<never>(() => undefined)],
  ])('is done all the same when what follows %s', async (_how, follow) => {
    vi.useFakeTimers();
    try {
      start(step.stored);
      await browser.session.put({ encryptionKey: 'of the unlock' });
      const page = await openWindow();
      const done = step.run(page, { ...beside, afterStoring: follow, afterRemoval: follow });
      const outcome = expect(done).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(page.BESIDE_LIMIT_MS);
      await outcome;
      expect(notDone).toHaveLength(1);
      expect(browser.local.all()).toEqual(step.leaves);
      expect(browser.session.all()).toEqual(
        step.endsUnlock ? {} : { encryptionKey: 'of the unlock' }
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells each call when its time is over, less than another window waits', async () => {
    vi.useFakeTimers();
    try {
      start(step.stored);
      const page = await openWindow();
      expect(page.BESIDE_LIMIT_MS).toBeLessThan(page.READ_LIMIT_MS);
      function untilTheEnd({ limit }: { limit: AbortSignal }) {
        return new Promise<never>((_, reject) =>
          limit.addEventListener('abort', () => reject(new Error('over')))
        );
      }
      const change = step.run(page, {
        ...beside,
        beforeStoring: (_next, _before, turn) => untilTheEnd(turn),
        beforeRemoval: (_stored, turn) => untilTheEnd(turn),
      });
      const outcome = expect(change).rejects.toThrow('over');
      await vi.advanceTimersByTimeAsync(page.BESIDE_LIMIT_MS);
      await outcome;
      expect(calls).toEqual([step.takenBack]);
    } finally {
      vi.useRealTimers();
    }
  });
});

it.each(['a new wallet', 'another wallet in place of the stored one', 'a new password'] as const)(
  '%s asks the page before anything changes, and again right before the write',
  async name => {
    const step = steps[name];
    const left = new Error('left');
    for (const [leavesAt, expected] of [
      [1, ['asked']],
      [2, ['asked', 'before storing', 'asked', 'not stored']],
    ] as const) {
      start(step.stored);
      calls = [];
      let asked = 0;
      const change = step.run(await openWindow(), beside, () => {
        note('asked');
        asked += 1;
        if (asked === leavesAt) throw left;
      });
      await expect(change).rejects.toBe(left);
      expect(calls.map(call => call.split(' while')[0])).toEqual(expected);
      expect(browser.local.writes).toEqual([]);
    }
  }
);

it('a change that begins while the first wallet waits comes after it, and is refused', async () => {
  start(undefined);
  const page = await openWindow();
  const isWaiting = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  const storing = page.writeOwnState(ledger, {
    ...beside,
    async beforeStoring() {
      isWaiting.resolve();
      await answer.promise;
      return { notes: 'of this step' };
    },
  });
  await isWaiting.promise;
  const change = page.createStoredWallet(B, whileShown, removal.fresh, beside);
  const refused = expect(change).rejects.toMatchObject({ refusal: 'unreadable' });
  answer.resolve();
  await storing;
  await refused;
  expect(calls).toEqual(['after storing while stored: ledger']);
  expect(browser.local.all()).toEqual({ [ROOT]: ledger, notes: 'of this step' });
  expect(page.ownWalletId()).toBe(page.walletIdOf(ledger));
  expect(page.hasLostWallet()).toBe(false);
});

it('a state without a wallet, and one of the same wallet, are stored without a call', async () => {
  start(undefined);
  await (await openWindow()).writeOwnState({ settings: 1 }, refusing);
  start(A);
  await (await openWindow()).writeOwnState({ ...A, settings: 1 }, refusing);
  expect(browser.local.all()).toEqual({ [ROOT]: { ...A, settings: 1 } });
});

it.each([
  ['a new wallet', 'silent'],
  ['a new password', 'silent'],
  ['a removal', 'unknown'],
] as const)(
  '%s is not carried out after the time is over, and is told as %s',
  async (name, refusal) => {
    vi.useFakeTimers();
    try {
      const step = steps[name];
      start(step.stored);
      const before = browser.local.all();
      const page = await openWindow();
      const answer = Promise.withResolvers<void>();
      const change = step.run(page, {
        ...beside,
        beforeStoring: () => answer.promise.then(() => ({})),
        beforeRemoval: () => answer.promise.then(() => ({})),
      });
      const outcome = expect(change).rejects.toMatchObject({ refusal });
      await vi.advanceTimersByTimeAsync(page.CHANGE_LIMIT_MS);
      await outcome;
      answer.resolve();
      await vi.advanceTimersByTimeAsync(page.CHANGE_LIMIT_MS);
      expect(calls).toEqual([step.takenBack]);
      expect(page.hasLostWallet()).toBe(false);
      expect(browser.local.writes).toEqual([]);
      expect(browser.local.all()).toEqual(before);
    } finally {
      vi.useRealTimers();
    }
  }
);
