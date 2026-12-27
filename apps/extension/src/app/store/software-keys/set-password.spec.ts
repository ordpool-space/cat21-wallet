import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import {
  answerAtOnce,
  derivationAt,
  keyFor,
  loadPasswordWorker,
} from '@tests/unit/password-worker';
import { plainWords, withFullWidth, withLigatures } from '@tests/unit/words-in-other-letters';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * @test-kind integration
 * Real:   the action that sets the password, the store, the password worker
 * Faked:  argon2-browser, the browser's `Worker`, the history of an address, `chrome.storage`
 *         and the lock manager
 * Proves: what is stored after a password was set opens with that password
 */
vi.mock('axios');
const openSession = vi.hoisted(() => vi.fn<(key: string) => Promise<void>>());
vi.mock('@app/store/session-restore', () => ({ initalizeWalletSession: openSession }));

// A published test vector of BIP39: no wallet anyone uses.
const secretKey = `${'abandon '.repeat(11)}about`;
const fingerprint = '73c5da0a';

afterEach(() => vi.unstubAllGlobals());

async function openPage(entered = secretKey) {
  openSession.mockReset().mockResolvedValue();
  const { decryptMnemonic } = await loadPasswordWorker();
  const { local, chromeStorage } = browserStorage();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  vi.stubGlobal('chrome', { ...chrome, storage: chromeStorage });
  const { persistor, store } = await import('@app/store');
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  const { walletIdOf } = await import('@shared/storage/wallet-of-window');
  const { bitcoinClient, bnsV2Client, stacksClient } = await import('@leather.io/query');
  const { inMemoryKeyActions } = await import('../in-memory-key/in-memory-key.actions');
  const { keyActions } = await import('./software-key.actions');
  const btcClient = bitcoinClient({ networkName: 'mainnet', basePath: 'http://localhost' });
  vi.spyOn(btcClient.addressApi, 'getAddressTransactionCount').mockResolvedValue(0);
  // As the app notes the words it makes.
  (await import('@app/common/backed-up-key')).keepMade(entered);
  store.dispatch(inMemoryKeyActions.generateWalletKey(entered));

  return {
    setPassword(password: string) {
      const replacedId = walletIdOf(store.getState());
      return store.dispatch(
        keyActions.setWalletEncryptionPassword({
          password,
          btcClient,
          bnsV2Client: bnsV2Client(),
          stxClient: stacksClient('http://localhost'),
          shown: { secretKey: entered, isShown: () => true },
          restored:
            replacedId === null ? null : { secretKey: entered, replacedId, isSameWallet: true },
        })
      );
    },
    stored: () => local.all()['persist:root'],
    /** From what is stored in the window's state, which is stored first. */
    open(password: string, id = fingerprint) {
      const { salt, entities } = store.getState().softwareKeys;
      const { encryptedSecretKey = '' } = entities[id] ?? {};
      return decryptMnemonic({ password, salt, encryptedSecretKey });
    },
  };
}

describe('the stored wallet after its password was set', { timeout: 30_000 }, () => {
  it.each([
    ['in their order', [0, 1]],
    ['the other way round', [1, 0]],
  ])('opens with it when it was set twice at once and that ended %s', async (_, order) => {
    const page = await openPage();
    const both = Promise.allSettled([
      page.setPassword('a password'),
      page.setPassword('a password'),
    ]);
    await derivationAt(1);
    for (const position of order) {
      (await derivationAt(position)).end();
      await new Promise(resolve => setImmediate(resolve));
    }
    answerAtOnce();
    // The wallet is stored by one of them, and the other one finds it there.
    expect((await both).map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await page.open('a password')).toMatchObject({
      secretKey,
      encryptionKey: openSession.mock.lastCall?.[0],
    });
  });

  it('is the one of before when the new one did not open again', async () => {
    const page = await openPage();
    const first = page.setPassword('the first password');
    (await derivationAt(0)).end();
    (await derivationAt(1)).end();
    await first;
    const before = page.stored();

    const second = expect(page.setPassword('the second password')).rejects.toThrow(
      'The encrypted Secret Key did not open again'
    );
    (await derivationAt(2)).end(keyFor('the second password', 'another salt'));
    (await derivationAt(3)).end();
    await second;
    expect(page.stored()).toEqual(before);
    expect(openSession).toHaveBeenCalledTimes(1);
    answerAtOnce();
    expect(await page.open('the first password')).toMatchObject({ secretKey });
  });

  it.each([
    ['ligatures', withLigatures],
    ['full-width letters', withFullWidth],
  ])('is the one of the plain words when these were entered with %s', async (_, entered) => {
    const page = await openPage(entered);
    answerAtOnce();
    await page.setPassword('a password');
    const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
    const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
      '../accounts/blockchain/bitcoin/native-segwit-account.hooks'
    );
    const { getTaprootMainnetAddressFromMnemonic } = await import(
      '../accounts/blockchain/bitcoin/taproot-account.hooks'
    );
    const id = getMnemonicRootKeyFingerprint(plainWords);
    const { secretKey: opened } = await page.open('a password', id);
    expect(opened).toBe(plainWords);
    for (const addressOf of [
      getNativeSegwitMainnetAddressFromMnemonic,
      getTaprootMainnetAddressFromMnemonic,
    ]) {
      const { address } = addressOf(plainWords)(0);
      expect(address).toMatch(/^bc1/u);
      expect(addressOf(opened)(0).address).toBe(address);
      // What the window shows before the first restart is made of the entered letters.
      expect(addressOf(entered)(0).address).toBe(address);
    }
  });
});
