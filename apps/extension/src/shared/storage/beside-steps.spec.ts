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
  beforeRemoval() {
    note('before the removal');
    return Promise.resolve();
  },
  afterRemoval() {
    note('after the removal');
    return Promise.resolve();
  },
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
    leaves: { [ROOT]: B, notes: 'of this step' },
  },
  'the first state with a wallet': {
    stored: undefined,
    run: (page: Page, with_: Beside) => page.writeOwnState(ledger, with_),
    calls: ['before storing while stored: none', 'after storing while stored: ledger'],
    leaves: { [ROOT]: ledger, notes: 'of this step' },
  },
  'a removal': {
    stored: A,
    run: (page: Page, with_: Beside) =>
      page.removeStoredWallet(page.ownWalletId() ?? '', removal, with_),
    calls: ['before the removal while stored: A', 'after the removal while stored: none'],
    leaves: { limits: 'fresh' },
  },
};

function start(root: unknown) {
  browser = browserStorage({ local: root === undefined ? {} : { [ROOT]: root } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
}

beforeEach(() => {
  calls = [];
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

  it('changes nothing when it is refused', async () => {
    start(step.stored);
    const before = browser.local.all();
    await expect(step.run(await openWindow(), refusing)).rejects.toThrow('refused');
    expect(calls).toEqual([]);
    expect(browser.local.writes).toEqual([]);
    expect(browser.local.all()).toEqual(before);
  });

  it('is not told as done when the storage refuses it', async () => {
    start(step.stored);
    const before = browser.local.all();
    const page = await openWindow();
    for (const call of ['set', 'remove'] as const)
      browser.local.before.set(call, () => Promise.reject(new Error('IO error')));
    await expect(step.run(page, beside)).rejects.toThrow();
    expect(calls).toEqual(step.calls.slice(0, 1));
    expect(browser.local.all()).toEqual(before);
  });
});

it.each(['a new wallet', 'another wallet in place of the stored one', 'a new password'] as const)(
  '%s asks the page last, right before the write',
  async name => {
    const step = steps[name];
    start(step.stored);
    const left = new Error('left');
    const page = await openWindow();
    const change = step.run(page, beside, () => {
      note('asked');
      throw left;
    });
    await expect(change).rejects.toBe(left);
    expect(calls.map(call => call.split(' while')[0])).toEqual(['before storing', 'asked']);
    expect(browser.local.writes).toEqual([]);
  }
);

it('a state without a wallet, and one of the same wallet, are stored without a call', async () => {
  start(undefined);
  await (await openWindow()).writeOwnState({ settings: 1 }, refusing);
  start(A);
  await (await openWindow()).writeOwnState({ ...A, settings: 1 }, refusing);
  expect(browser.local.all()).toEqual({ [ROOT]: { ...A, settings: 1 } });
});

it.each(['a new wallet', 'a new password', 'a removal'] as const)(
  '%s is not carried out after the time is over',
  async name => {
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
        beforeRemoval: () => answer.promise,
      });
      const outcome = expect(change).rejects.toMatchObject({ refusal: 'unknown' });
      await vi.advanceTimersByTimeAsync(page.CHANGE_LIMIT_MS);
      await outcome;
      answer.resolve();
      await vi.advanceTimersByTimeAsync(page.CHANGE_LIMIT_MS);
      expect(browser.local.writes).toEqual([]);
      expect(browser.local.all()).toEqual(before);
    } finally {
      vi.useRealTimers();
    }
  }
);
