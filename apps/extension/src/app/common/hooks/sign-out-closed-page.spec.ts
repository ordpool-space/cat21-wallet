// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { freshLimits } from '@tests/unit/fresh-limits';
import type { requestWindow } from '@tests/unit/request-window';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY } from '@shared/storage/agent-limits-keys';
import { SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';

const dispatched = vi.hoisted(() => vi.fn());
// The monitors load the signing libraries, which jsdom cannot run.
vi.mock('@background/monitors/address-monitor', () => ({
  forgetMonitoredAddresses: () => undefined,
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@app/common/persistence', () => ({ queryClient: { clear: () => undefined } }));
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers: () => undefined }));
vi.mock('@app/query/bitcoin/clients/bitcoin-client', () => ({ useBitcoinClient: () => null }));
vi.mock('@app/query/stacks/bns/bns-v2-client', () => ({ useBnsV2Client: () => null }));
vi.mock('@app/store/common/api-clients.hooks', () => ({ useStacksClient: () => null }));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => null }));
vi.mock('@app/store/active/active.slice', () => ({ userSwitchesAccount: () => null }));
vi.mock('@app/store/chains/stx-chain.actions', () => ({ createNewAccount: () => null }));
vi.mock('@app/store/software-keys/software-key.actions', () => ({ keyActions: {} }));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({
  useActiveSoftwareKey: () => null,
  selectSoftwareKeys: () => [],
}));
vi.mock('@app/store', () => ({
  useAppDispatch: () => dispatched,
  persistor: {},
  store: {},
}));

const frame = { documentId: 'DOC', tabId: 7 };
const rejection = { error: { code: 4001 } };
const outcomeUnknown = {
  error: { code: -32603, message: 'It is not known whether the transaction was sent.' },
};

/** The page and the service worker, loaded anew for each test: a page that closed never ends its step. */
async function loadWallet() {
  vi.resetModules();
  return {
    ...(await import('@tests/unit/request-window')),
    ...(await import('@tests/unit/removing-worker')),
    ...(await import('@shared/messaging/answer-on-window-close')),
    ...(await import('@shared/storage/wallet-of-window')),
    ...(await import('@background/messaging/answer-closed-request')),
    ...(await import('./use-key-actions')),
  };
}

let wallet: Awaited<ReturnType<typeof loadWallet>>;
let browser: ReturnType<typeof requestWindow>;
let local: Map<string, unknown>;
let isPageOpen: boolean;

/** What a page that is closed asks for never happens, and it hears no answer. */
async function whileOpen<T>(step: () => Promise<T>) {
  if (!isPageOpen) return new Promise<T>(() => undefined);
  const answer = await step();
  return isPageOpen ? answer : new Promise<T>(() => undefined);
}

beforeEach(async () => {
  dispatched.mockReset();
  isPageOpen = true;
  wallet = await loadWallet();
  browser = wallet.requestWindow();
  local = new Map<string, unknown>([
    ['persist:root', storedRoot()],
    [SPEND_LEDGER_KEY, 'ledger'],
    ['other', 1],
  ]);
  vi.stubGlobal('chrome', {
    ...browser.chrome,
    runtime: {
      ...browser.chrome.runtime,
      sendMessage: (message: unknown) => whileOpen(() => wallet.sendToRemovingWorker(message)),
    },
    storage: {
      ...browser.chrome.storage,
      local: {
        get: () => Promise.resolve(Object.fromEntries(local)),
        set: (items: Record<string, unknown>) =>
          Promise.resolve(Object.entries(items).forEach(([name, value]) => local.set(name, value))),
        remove: (keys: string[]) => Promise.resolve(keys.forEach(name => local.delete(name))),
      },
    },
  });
  await wallet.openStoredWallet();
  await wallet.keepRequest('open', {
    frame,
    response: rejection,
    ifUnreadable: null,
    windowId: browser.windowId,
  });
});
afterEach(() => vi.unstubAllGlobals());

function signOut() {
  return renderHook(() => wallet.useKeyActions()).result.current.signOut();
}
function settle() {
  return new Promise(resolve => setTimeout(resolve));
}

test('the wallet is gone also when the page closes right after the click', async () => {
  void signOut();
  isPageOpen = false;
  await settle();
  expect([...local.keys()]).not.toContain('persist:root');
  expect(browser.stored()).not.toContain('key');
  // The page heard no answer, so it did not show the wallet as removed.
  expect(dispatched).not.toHaveBeenCalled();
});

test('the page shows no wallet once it is removed', async () => {
  await signOut();
  expect([...local.keys()]).not.toContain('persist:root');
  expect(dispatched).toHaveBeenCalledTimes(1);
});

test('a window that shows another wallet leaves the stored one, and says so', async () => {
  const other = storedRoot({ wallet: 'two' });
  local.set('persist:root', other);
  await expect(signOut()).rejects.toMatchObject({ refusal: 'changed' });
  expect(local.get('persist:root')).toEqual(other);
  const session = await browser.chrome.storage.session.get('encryptionKey');
  expect(Object.keys(session)).toEqual(['encryptionKey']);
  expect(dispatched).not.toHaveBeenCalled();
});

test('the wallet is gone while a page that was left has not taken its answer', async () => {
  browser.leaveSite();
  await signOut();
  expect([...local.keys()]).toEqual([SPEND_LEDGER_KEY, AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY]);
  expect(Object.fromEntries(local)).toEqual({ [SPEND_LEDGER_KEY]: 'ledger', ...freshLimits });
  expect(browser.stored()).not.toEqual([]);
  await vi.waitFor(() => expect(browser.stored()).toEqual([]), { timeout: 5_000 });
});

test('the notes of spent coins stay, since the same wallet restored needs them', async () => {
  const notes = { 'a coin': 'noted' };
  await browser.chrome.storage.session.set({ 'cat21:spent-coins': notes });
  await signOut();
  await settle();
  expect(await browser.chrome.storage.session.get('cat21:spent-coins')).toEqual({
    'cat21:spent-coins': notes,
  });
});

test.each([
  ['its rejection', () => Promise.resolve(), rejection],
  [
    'that the outcome is not known',
    () =>
      wallet.keepAnswerOnClose('open', 'sending', {
        kind: 'answer',
        response: outcomeUnknown,
        isOutcomeUnknown: true,
      }),
    outcomeUnknown,
  ],
])(
  'the window that closes with the wallet gives no second answer after %s',
  async (_, prepare, heard) => {
    await prepare();
    wallet.answerClosedRequests();
    await settle();
    // The other windows of the wallet close as they hear of the removal.
    dispatched.mockImplementation(() => browser.close());
    await signOut();
    await settle();
    expect(browser.answers).toEqual([heard]);
    expect(browser.stored()).toEqual([]);
  }
);
