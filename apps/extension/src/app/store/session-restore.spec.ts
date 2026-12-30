/**
 * @test-kind unit
 * Real:   the extension store and its redux-persist persistor, the in-memory-key slice,
 *         @stacks/encryption encrypt and decrypt
 * Faked:  chrome.storage.local.get (read by shared/storage/wallet-of-window.ts,
 *         answering a persisted root shaped by keySlice's entity state and
 *         persistConfig.version) and chrome.storage.session.get (the
 *         `{ encryptionKey }` record initalizeWalletSession writes); the test chooses when each answers
 * Proves: the popup restores the session keys whichever of the two reads finishes first, and a
 *         window that opens late has the keys of the unlock the wallet is in then
 */
import { Transaction } from '@scure/btc-signer';
import { bytesToHex } from '@stacks/common';
import { encryptMnemonic } from '@stacks/encryption';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { walletIdOf } from '@shared/storage/wallet-of-window';
import { decodeText } from '@shared/utils/text-encoding';

/*
 * `restoreWalletSession` runs on popup boot. It needs two reads that finish in
 * any order: the session key from `chrome.storage.session` and the encrypted
 * software keys, which reach the store when redux-persist rehydrates from
 * `chrome.storage.local`. These specs drive both reads by hand against the
 * real store and persistor, so the order is chosen by the test.
 */

const fingerprint = 'f0f0f0f0';
const sessionKey = 'session-encryption-key';
const mnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

interface Harness {
  releaseRehydration(): Promise<void>;
  sessionReads: number;
  /** The id of the unlock the session has; null when it does not answer. */
  unlockId: string | null;
  sessionAnswered: Promise<void>;
}

function deferredChromeStorage(persistedRoot: unknown, sessionValue: unknown): Harness {
  const sessionAnswered = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Record<string, unknown>>();
  let isAsked = false;
  const harness: Harness = {
    async releaseRehydration() {
      await vi.waitFor(() => expect(isAsked).toBe(true));
      answer.resolve({ 'persist:root': persistedRoot });
    },
    sessionReads: 0,
    unlockId: `${walletIdOf(persistedRoot)}:this unlock`,
    sessionAnswered: sessionAnswered.promise,
  };
  Object.assign(globalThis.chrome.storage.local, {
    get() {
      isAsked = true;
      return answer.promise;
    },
  });
  Object.assign(globalThis.chrome.storage, {
    session: {
      get() {
        harness.sessionReads += 1;
        sessionAnswered.resolve();
        if (harness.unlockId === null) return Promise.reject(new Error('IO error'));
        return Promise.resolve({
          encryptionKey: sessionValue,
          walletUnlockId: harness.unlockId,
        });
      },
    },
  });
  return harness;
}

async function persistedRootWithOneSoftwareKey() {
  const encrypted = await encryptMnemonic(mnemonic, sessionKey);
  return {
    softwareKeys: {
      ids: [fingerprint],
      entities: {
        [fingerprint]: {
          type: 'software',
          id: fingerprint,
          encryptedSecretKey: bytesToHex(encrypted),
        },
      },
      salt: 'its salt',
    },
    _persist: { version: 3, rehydrated: true },
  };
}

async function loadSubject() {
  const { restoreWalletSession } = await import('./session-restore');
  const { store, persistor } = await import('@app/store');
  return { restoreWalletSession, store, persistor };
}

function restoredSecretKey(state: { inMemoryKeys: { keys: Record<string, string> } }) {
  const bytes = state.inMemoryKeys.keys[fingerprint];
  return bytes === undefined ? undefined : decodeText(bytes);
}

describe('restoreWalletSession', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
    vi.resetModules();
  });

  it('restores the keys when the session read finishes before redux-persist rehydrates', async () => {
    const harness = deferredChromeStorage(await persistedRootWithOneSoftwareKey(), sessionKey);
    const { restoreWalletSession, store, persistor } = await loadSubject();

    const restoring = restoreWalletSession();
    await harness.sessionAnswered;

    expect(persistor.getState().bootstrapped).toBe(false);

    await harness.releaseRehydration();
    await restoring;

    expect(restoredSecretKey(store.getState())).toBe(mnemonic);
    expect(persistor.getState().bootstrapped).toBe(true);
  });

  it('restores the keys when redux-persist rehydrated before the session read', async () => {
    const harness = deferredChromeStorage(await persistedRootWithOneSoftwareKey(), sessionKey);
    const { restoreWalletSession, store, persistor } = await loadSubject();

    await harness.releaseRehydration();
    await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));

    await restoreWalletSession();

    expect(restoredSecretKey(store.getState())).toBe(mnemonic);
  });

  it('keeps the id of the unlock it was read with, for what this window signs', async () => {
    const root = await persistedRootWithOneSoftwareKey();
    const harness = deferredChromeStorage(root, sessionKey);
    const { restoreWalletSession } = await loadSubject();
    const { noteSigning, unlockIdOf } = await import('./unlock-id');
    await harness.releaseRehydration();
    await restoreWalletSession();
    const tx = new Transaction({ allowUnknownOutputs: true });
    tx.addInput({ txid: 'aa'.repeat(32), index: 0 });
    tx.addOutput({ script: new Uint8Array([0x51]), amount: 1n });
    noteSigning(tx.toPSBT(), {
      accountId: 'aabbccdd:0',
      isAccountNamedByRequest: false,
      networkId: 'mainnet',
      isNetworkNamedBySite: false,
    });
    expect(unlockIdOf(bytesToHex(tx.unsignedTx))).toBe(`${walletIdOf(root)}:this unlock`);
  });

  it.each([
    ['it was locked', ''],
    ['it was locked and unlocked again', 'the next unlock'],
    ['the session does not answer', null],
  ])('takes no key when %s while it read', async (_, unlockId) => {
    const harness = deferredChromeStorage(await persistedRootWithOneSoftwareKey(), sessionKey);
    const { restoreWalletSession, store } = await loadSubject();
    const restoring = restoreWalletSession();
    await harness.sessionAnswered;
    harness.unlockId = unlockId;
    await harness.releaseRehydration();
    await restoring;
    expect(store.getState().inMemoryKeys.keys).toEqual({});
  });

  it('returns without waiting for rehydration when there is no session key', async () => {
    const harness = deferredChromeStorage(await persistedRootWithOneSoftwareKey(), undefined);
    const { restoreWalletSession, store, persistor } = await loadSubject();

    await restoreWalletSession();

    expect(harness.sessionReads).toBe(1);
    expect(persistor.getState().bootstrapped).toBe(false);
    expect(store.getState().inMemoryKeys.keys).toEqual({});
  });
});

describe('the keys of a window that opens late', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function unlocked(root: unknown, name: string) {
    return {
      encryptionKey: sessionKey,
      walletUnlocked: true,
      walletUnlockId: `${walletIdOf(root)}:${name}`,
    };
  }

  /** The window is made while the wallet is as `before` says, and gets its state after `meanwhile`. */
  async function openLate(
    before: 'locked' | 'unlocked',
    meanwhile: (browser: ReturnType<typeof browserStorage>, root: unknown) => Promise<void>,
    /** Runs once the window has its keys, in the read of the stored wallet that follows. */
    whileComparing?: (browser: ReturnType<typeof browserStorage>) => Promise<void>,
    ends: 'loaded' | 'failed' = 'loaded'
  ) {
    const root = await persistedRootWithOneSoftwareKey();
    const browser = browserStorage({
      local: { 'persist:root': root },
      session: before === 'unlocked' ? unlocked(root, 'this unlock') : {},
    });
    vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
    const read = Promise.withResolvers<void>();
    browser.local.before.set('get', () => read.promise);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { restoreWalletSession, store } = await loadSubject();
    const { openLateWindow } = await import('./late-start');
    const { stateAtStart } = await import('@shared/storage/wallet-of-window');
    const { unlockOfWindow } = await import('./unlock-id');
    openLateWindow();
    const restored = restoreWalletSession();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(stateAtStart()).toBe('late');
    browser.local.before.clear();
    vi.useRealTimers();
    await meanwhile(browser, root);
    const compared = vi.fn<() => void>();
    const unsubscribe = store.subscribe(() => {
      if (whileComparing === undefined || restoredSecretKey(store.getState()) === undefined) return;
      unsubscribe();
      browser.local.before.set('get', async () => {
        browser.local.before.clear();
        await whileComparing(browser);
        compared();
      });
    });
    read.resolve();
    await restored;
    await vi.waitFor(() => expect(stateAtStart()).toBe(ends));
    expect(compared).toHaveBeenCalledTimes(whileComparing === undefined ? 0 : 1);
    return { key: restoredSecretKey(store.getState()), unlock: unlockOfWindow().id, root };
  }

  it('are there as soon as it opens, when the wallet stayed unlocked', async () => {
    const { key, unlock, root } = await openLate('unlocked', () => Promise.resolve());
    expect(key).toBe(mnemonic);
    expect(unlock).toBe(`${walletIdOf(root)}:this unlock`);
  });

  it('are not there when the wallet was locked meanwhile, so the password is asked', async () => {
    const { key, unlock } = await openLate('unlocked', browser =>
      browser.chromeStorage.session.remove(['encryptionKey', 'walletUnlocked', 'walletUnlockId'])
    );
    expect(key).toBeUndefined();
    expect(unlock).toBeNull();
  });

  it('are gone again when the wallet is locked while it is compared', async () => {
    const { key, unlock } = await openLate(
      'unlocked',
      () => Promise.resolve(),
      browser =>
        browser.chromeStorage.session.remove(['encryptionKey', 'walletUnlocked', 'walletUnlockId'])
    );
    expect(key).toBeUndefined();
    expect(unlock).toBeNull();
  });

  it('are gone again when it does not open, as another wallet is stored', async () => {
    const { key } = await openLate(
      'unlocked',
      () => Promise.resolve(),
      browser => browser.chromeStorage.local.remove('persist:root'),
      'failed'
    );
    expect(key).toBeUndefined();
  });

  it('are those of the unlock it is in now, when it was locked before', async () => {
    const { key, unlock, root } = await openLate('locked', (browser, root) =>
      browser.session.put(unlocked(root, 'the next unlock'))
    );
    expect(key).toBe(mnemonic);
    expect(unlock).toBe(`${walletIdOf(root)}:the next unlock`);
  });
});
