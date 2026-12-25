import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

import { openStoredWallet } from '@shared/storage/wallet-of-window';

import { isWalletUnlocked, lockSessionWithoutId, readUnlockId } from '@background/cat21/key-access';

import { clearWalletSession, initalizeWalletSession } from './session-restore';

vi.mock('@app/store', () => ({ persistor: {}, store: {} }));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({
  selectSoftwareKeys: () => [],
}));

let session: ReturnType<typeof requestWindow>['chrome']['storage']['session'];
// The session starts for the window's own wallet; here there is none, and it was opened so.
beforeAll(() => openStoredWallet());
beforeEach(async () => {
  const browser = requestWindow();
  vi.stubGlobal('chrome', browser.chrome);
  session = browser.chrome.storage.session;
  await session.remove(['encryptionKey', 'walletUnlockId']);
});
afterEach(() => vi.unstubAllGlobals());

test('the background knows the wallet as unlocked from the session until it is cleared', async () => {
  expect(await isWalletUnlocked(session)).toBe(false);
  await initalizeWalletSession('key');
  expect(await isWalletUnlocked(session)).toBe(true);
  await clearWalletSession();
  expect(await isWalletUnlocked(session)).toBe(false);
  expect(await session.get(null)).toEqual({});
});

test('the key, the entry that says it is there and the id of the unlock are written and removed in one step', async () => {
  const set = vi.spyOn(session, 'set');
  const remove = vi.spyOn(session, 'remove');
  await initalizeWalletSession('key');
  await clearWalletSession();
  expect(set.mock.calls).toEqual([
    [{ encryptionKey: 'key', walletUnlocked: true, walletUnlockId: expect.any(String) }],
  ]);
  expect(remove.mock.calls).toEqual([
    [['encryptionKey', 'walletUnlocked', 'walletUnlockId', 'cat21:send-again']],
  ]);
});

test('every unlock has an id of its own', async () => {
  await initalizeWalletSession('key');
  const first = await readUnlockId(session);
  await clearWalletSession();
  expect(await readUnlockId(session)).toBeNull();
  await initalizeWalletSession('key');
  const second = await readUnlockId(session);
  expect(first).toEqual(expect.any(String));
  expect(second).toEqual(expect.any(String));
  expect(second).not.toBe(first);
});

test('a key without an id is removed once, any other session stays', async () => {
  await session.set({ encryptionKey: 'key', walletUnlocked: true, other: 1 });
  await lockSessionWithoutId(session);
  expect(await session.get(null)).toEqual({ other: 1 });

  await initalizeWalletSession('key');
  const unlocked = await session.get(null);
  await lockSessionWithoutId(session);
  expect(await session.get(null)).toEqual(unlocked);
});

test('an unlock while the service worker looks for a key without an id stays', async () => {
  const get = session.get;
  vi.spyOn(session, 'get').mockImplementationOnce(async keys => {
    const found = await get(keys);
    await initalizeWalletSession('key');
    return found;
  });
  await lockSessionWithoutId(session);
  expect(await isWalletUnlocked(session)).toBe(true);
});
