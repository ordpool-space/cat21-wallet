/**
 * @test-kind integration
 * Real:   the store with redux-persist, the pages' account and network, the check before a
 *         signature and the one of the service worker before a transaction goes out
 * Faked:  chrome.storage and the lock manager; the web worker that stretches the password,
 *         with one hash, the one the states were stored with
 * Proves: a stored wallet can sign with the account and the network its pages show, from the
 *         first moment, also without any switch
 *
 * `stored-states.json` holds what the store of f04e27553 stored on 2026-12-24 with the public
 * test phrase: new, after a switch, on a Ledger, and brought over from two older layouts.
 */
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex } from '@noble/hashes/utils';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import storedStates from '@tests/unit/stored-states.json';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SignedFor } from '@shared/cat21/signed-for';

vi.mock('@shared/crypto/generate-encryption-key', () => ({
  // 48 bytes, as the real one gives.
  deriveEncryptionKey: ({ password, salt }: { password: string; salt: string }) =>
    Promise.resolve(bytesToHex(sha512(`${salt} ${password}`).slice(0, 48))),
}));

async function openWindow(root: unknown) {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  const browser = browserStorage({ local: { 'persist:root': root } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  vi.resetModules();
  const { persistor, store } = await import('@app/store');
  const { selectCurrentAccount } = await import('./software-keys/software-key.selectors');
  const { selectCurrentNetwork } = await import('./networks/networks.selectors');
  const { keyActions } = await import('./software-keys/software-key.actions');
  const { initalizeWalletSession } = await import('./session-restore');
  const { assertSigningOwnWallet } = await import('@app/common/assert-signing-own-wallet');
  const { assertOrderInUse } = await import('@background/cat21/order-in-use');
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  // What the window does once the password is right.
  await initalizeWalletSession('the key of this unlock');

  function shown(): SignedFor {
    const { fingerprint, accountIndex } = selectCurrentAccount(store.getState());
    return {
      accountId: `${fingerprint}:${accountIndex}`,
      networkId: selectCurrentNetwork(store.getState()).id,
      isAccountNamedByRequest: false,
      isNetworkNamedBySite: false,
    };
  }
  return {
    shown,
    unlock: () => store.dispatch(keyActions.unlockWalletAction('a password')),
    flush: () => persistor.flush(),
    sign: (signedFor: SignedFor) => assertSigningOwnWallet(signedFor),
    send: (signedFor: SignedFor) =>
      assertOrderInUse(
        { ...signedFor, unlockId: 'one', walletId: 'this one' },
        {
          readRoot: () => Promise.resolve(browser.local.all()['persist:root']),
          readUnlockId: () => Promise.resolve('one'),
          readWalletId: () => Promise.resolve('this one'),
        }
      ),
  };
}
afterEach(() => vi.unstubAllGlobals());

const TEST_WALLET = '73c5da0a';

describe('a stored wallet signs with what its pages show', { timeout: 60_000 }, () => {
  it.each([
    ['a new wallet', `${TEST_WALLET}:0`, 'mainnet'],
    ['a wallet on its second account and a test network', `${TEST_WALLET}:1`, 'testnet4'],
    ['a wallet on a Ledger', `${TEST_WALLET}:0`, 'mainnet'],
    ['layout 2, opened', `${TEST_WALLET}:1`, 'mainnet'],
    ['layout 2, unlocked', `${TEST_WALLET}:1`, 'mainnet'],
    ['layout 0, opened', '00000000:0', 'mainnet'],
    ['layout 0, unlocked', `${TEST_WALLET}:0`, 'mainnet'],
  ] as const)('%s', async (name, accountId, networkId) => {
    const page = await openWindow(storedStates[name]);
    expect(page.shown()).toMatchObject({ accountId, networkId });
    await page.sign(page.shown());
    await page.send(page.shown());
    const other = { ...page.shown(), accountId: `${TEST_WALLET}:7` };
    await expect(page.sign(other)).rejects.toThrow('The wallet is on another account or network');
  });

  it('that learns its fingerprint with the password', async () => {
    const page = await openWindow(storedStates['layout 0, opened']);
    await page.unlock();
    await page.flush();
    expect(page.shown()).toMatchObject({ accountId: `${TEST_WALLET}:0` });
    await page.sign(page.shown());
    await page.send(page.shown());
  });

  it('while no account is set, with the first one', async () => {
    const root = { ...storedStates['layout 0, opened'], active: { account: null } };
    const page = await openWindow(root);
    expect(page.shown()).toMatchObject({ accountId: '00000000:0' });
    await page.sign(page.shown());
    await page.send(page.shown());
  });
});
