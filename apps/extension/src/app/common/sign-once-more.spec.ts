// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   both checks of the stored wallet around a signature, the unlock of the window
 * Faked:  chrome.storage with its events, the lock manager, the signature itself
 * Proves: one more signature for what is signed already is refused after a lock without the
 *         sentence that nothing was signed, whenever the lock falls
 */
import '@tests/unit/jsdom-bytes';

import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const AFTER =
  'The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.';
const signedFor = {
  accountId: 'aabbccdd:0',
  networkId: 'mainnet',
  isAccountNamedByRequest: false,
  isNetworkNamedBySite: false,
};
let browser: ReturnType<typeof browserStorage>;

beforeEach(() => {
  vi.resetModules();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  browser = browserStorage({
    local: { 'persist:root': storedRoot() },
    session: { walletUnlockId: 'this unlock' },
  });
  vi.stubGlobal('chrome', { storage: browser.chromeStorage });
});
afterEach(() => vi.unstubAllGlobals());

async function openWindow() {
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { keepUnlockId } = await import('@app/store/unlock-id');
  const { missedLockReason } = await import('./missed-lock');
  const { assertSigningOwnWallet, signOnceMore } = await import('./assert-signing-own-wallet');
  await openStoredWallet();
  keepUnlockId('this unlock');
  browser.stopTelling();
  const made = vi.fn(() => 'the signature');
  return {
    made,
    missedLockReason,
    /** As the signer of the wallet: it looks once more right before the signature. */
    signOnceMore: (
      before: () => Promise<unknown> = () => Promise.resolve(),
      openOutcome: string | null = null
    ) =>
      signOnceMore(signedFor, openOutcome, async () => {
        await before();
        await assertSigningOwnWallet(signedFor);
        return made();
      }),
  };
}
function lock() {
  return browser.session.put({ walletUnlockId: 'the next unlock' });
}

it('is made in an open wallet', async () => {
  const { signOnceMore, missedLockReason } = await openWindow();
  expect(await signOnceMore()).toBe('the signature');
  expect(missedLockReason()).toBeNull();
});

it('is not begun after a lock', async () => {
  const { signOnceMore, missedLockReason, made } = await openWindow();
  await lock();
  const before = vi.fn(() => Promise.resolve());
  await expect(signOnceMore(before)).rejects.toThrow(AFTER);
  expect(before).not.toHaveBeenCalled();
  expect(made).not.toHaveBeenCalled();
  expect(missedLockReason()).toBe(AFTER);
});

it('is not made when the lock falls after the first look', async () => {
  const { signOnceMore, missedLockReason, made } = await openWindow();
  await expect(signOnceMore(lock)).rejects.toThrow(AFTER);
  expect(made).not.toHaveBeenCalled();
  expect(missedLockReason()).toBe(AFTER);
});

it('fails with its own reason in an open wallet', async () => {
  const { signOnceMore, missedLockReason } = await openWindow();
  const own = new Error('No taproot signer');
  await expect(signOnceMore(() => Promise.reject(own))).rejects.toBe(own);
  expect(missedLockReason()).toBeNull();
});

it.each([
  ['before', true],
  ['after', false],
])(
  'does not say that nothing was sent when the lock falls %s the first look and an earlier try may have arrived',
  async (_label, isBefore) => {
    const { signOnceMore, missedLockReason, made } = await openWindow();
    if (isBefore) await lock();
    await expect(signOnceMore(lock, 'It may be there.')).rejects.toThrow(AFTER);
    expect(made).not.toHaveBeenCalled();
    expect(missedLockReason()).toBe('It may be there.');
  }
);
