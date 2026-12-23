import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { isWalletUnlocked } from '@background/cat21/key-access';

import { clearWalletSession, initalizeWalletSession } from './session-restore';

vi.mock('@app/store', () => ({ persistor: {}, store: {} }));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({
  selectSoftwareKeys: () => [],
}));

let session: ReturnType<typeof requestWindow>['chrome']['storage']['session'];
beforeEach(async () => {
  const browser = requestWindow();
  vi.stubGlobal('chrome', browser.chrome);
  session = browser.chrome.storage.session;
  await session.remove('encryptionKey');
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

test('the key and the entry that says it is there are written and removed in one step', async () => {
  const set = vi.spyOn(session, 'set');
  const remove = vi.spyOn(session, 'remove');
  await initalizeWalletSession('key');
  await clearWalletSession();
  expect(set.mock.calls).toEqual([[{ encryptionKey: 'key', walletUnlocked: true }]]);
  expect(remove.mock.calls).toEqual([[['encryptionKey', 'walletUnlocked']]]);
});
