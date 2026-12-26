// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { sendToRemovingWorker } from '@tests/unit/removing-worker';
import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { resetWallet } from '@leather.io/state';

import { keepRequest } from '@shared/messaging/answer-on-window-close';
import { openStoredWallet } from '@shared/storage/wallet-of-window';

import { dropUndelivered, keepUndelivered } from '@background/messaging/undelivered-answers';

import { useKeyActions } from './use-key-actions';

const steps = vi.hoisted(() => new Array<string>());
vi.mock('@shared/storage/goes-with-wallet', async importOriginal => {
  const original = await importOriginal<{ clearChromeStorage(id: string | null): Promise<void> }>();
  return {
    ...original,
    async clearChromeStorage(id: string | null) {
      await original.clearChromeStorage(id);
      steps.push('storage cleared');
    },
  };
});
/** The step after the removal that fails. */
const failing = vi.hoisted(() => ({ step: '' }));
function step(name: string) {
  steps.push(name);
  if (failing.step === name) throw new Error('no such step');
}
vi.mock('@background/messaging/undelivered-answers', async importOriginal => {
  const original =
    await importOriginal<typeof import('@background/messaging/undelivered-answers')>();
  return { ...original, dropUndelivered: vi.fn(original.dropUndelivered) };
});
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => step('analytics') } }));
vi.mock('@app/common/persistence', () => ({ queryClient: { clear: () => step('queries') } }));
// The monitors load the signing libraries, which jsdom cannot run.
vi.mock('@background/monitors/address-monitor', () => ({
  forgetMonitoredAddresses: () => undefined,
}));
vi.mock('@app/common/store-utils', () => ({
  matchLocalStorageToWallet: () => undefined,
  partiallyClearLocalStorage: () => step('local storage'),
}));
vi.mock('@app/query/bitcoin/address-scan', () => ({
  forgetAddressScanFrontiers: () => step('address scan'),
}));
vi.mock('@app/query/bitcoin/clients/bitcoin-client', () => ({ useBitcoinClient: () => null }));
vi.mock('@app/query/stacks/bns/bns-v2-client', () => ({ useBnsV2Client: () => null }));
vi.mock('@app/store/common/api-clients.hooks', () => ({ useStacksClient: () => null }));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => null }));
vi.mock('@app/store/active/active.slice', () => ({ userSwitchesAccount: () => null }));
vi.mock('@app/store/chains/stx-chain.actions', () => ({ createNewAccount: () => null }));
vi.mock('@app/store/software-keys/software-key.actions', () => ({
  keyActions: { unlockWalletAction: (password: string) => ({ type: `unlock with ${password}` }) },
}));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({
  useActiveSoftwareKey: () => null,
  selectSoftwareKeys: () => [],
}));
vi.mock('@app/store', () => ({
  useAppDispatch: () => (action: { type: string }) => step(action.type),
  persistor: {},
  store: { getState: () => ({}) },
}));

const frame = { documentId: 'DOC', tabId: 7 };
const sent = { result: { txid: 'ab' } };
let browser: ReturnType<typeof requestWindow>;
beforeEach(async () => {
  steps.length = 0;
  failing.step = '';
  browser = requestWindow();
  Object.assign(browser.chrome.runtime, { sendMessage: sendToRemovingWorker });
  Object.assign(browser.chrome.storage, {
    local: { ...chrome.storage.local, remove: () => Promise.resolve() },
  });
  vi.stubGlobal('chrome', browser.chrome);
  await openStoredWallet();
  await browser.chrome.storage.session.set({ encryptionKey: 'key' });
  await keepUndelivered('sent', { ...frame, response: sent });
  await keepUndelivered('refusal', { ...frame, response: { error: { code: 4001 } } });
});
afterEach(() => vi.unstubAllGlobals());

function keyActions() {
  return renderHook(() => useKeyActions()).result.current;
}

test('a locked wallet keeps only the answers that name a transaction', async () => {
  await keyActions().lockWallet({ afterLock: () => steps.push('locked') });
  expect(browser.stored()).toEqual([expect.objectContaining({ response: sent })]);
  expect(steps).toEqual(['inMemoryKey/lockWallet', 'locked']);
});

test.each(['get', 'remove'] as const)(
  'a locked wallet keeps no signature when the storage fails once (%s)',
  async step => {
    await browser.chrome.storage.session.remove(['undelivered-answer-refusal']);
    await keepUndelivered('signature', { ...frame, response: { result: { hex: '70736274ff' } } });
    // The first removal is the one of the session key.
    browser.failStorage(step, step === 'remove' ? 2 : 1);
    await keyActions().lockWallet({});
    expect(browser.stored()).toEqual([expect.objectContaining({ response: sent })]);
  }
);

test('a removed wallet leaves no answer', async () => {
  await keyActions().signOut();
  await vi.waitFor(() => expect(browser.stored()).toEqual([]));
  expect(steps).toContain('storage cleared');
});

test('a page that is there hears its answer as the wallet is removed', async () => {
  const response = { error: { code: 4001 } };
  await keepRequest('open', { frame, response, ifUnreadable: null, windowId: browser.windowId });
  await keyActions().signOut();
  await vi.waitFor(() => expect(browser.stored()).toEqual([]));
  expect(browser.answers).toEqual(expect.arrayContaining([sent, response]));
  expect(browser.answers).toHaveLength(3);
});

test.each([
  ['locked', 'inMemoryKey/lockWallet'],
  ['removed', 'storage cleared'],
])('the wallet is %s also when the answers cannot be read', async (end, step) => {
  const { session } = browser.chrome.storage;
  vi.spyOn(session, 'get').mockRejectedValue(new Error('no storage'));
  const actions = keyActions();
  await (end === 'locked' ? actions.lockWallet({}) : actions.signOut());
  expect(steps).toContain(step);
  expect(browser.stored()).not.toContain('key');
});

test('a removed wallet is told as removed when its answers are not dropped', async () => {
  vi.mocked(dropUndelivered).mockRejectedValueOnce(new Error('no storage'));
  await keyActions().signOut();
  expect(steps).toEqual([
    'storage cleared',
    resetWallet.type,
    'local storage',
    'analytics',
    'queries',
  ]);
});

test.each([resetWallet.type, 'local storage', 'analytics', 'queries'])(
  'a removed wallet is told as removed when the step after it fails: %s',
  async name => {
    failing.step = name;
    await keyActions().signOut();
    expect(steps).toEqual([
      'storage cleared',
      resetWallet.type,
      'local storage',
      'analytics',
      'queries',
    ]);
    await vi.waitFor(() => expect(browser.stored()).toEqual([]));
  }
);

test.each([
  ['the next address scan is prepared', ''],
  ['that fails', 'address scan'],
])('an unlock checks the password when %s', async (_, name) => {
  failing.step = name;
  await keyActions().unlockWallet('a password');
  expect(steps).toEqual(['address scan', 'unlock with a password']);
});
