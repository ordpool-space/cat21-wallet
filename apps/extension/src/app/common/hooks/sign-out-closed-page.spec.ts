// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { keepAnswerOnClose, keepRequest } from '@shared/messaging/answer-on-window-close';
import { SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';

import { answerClosedRequests } from '@background/messaging/answer-closed-request';

import { useKeyActions } from './use-key-actions';

const dispatched = vi.hoisted(() => vi.fn());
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

let browser: ReturnType<typeof requestWindow>;
let local: Map<string, unknown>;
let isPageOpen: boolean;

/** What a page that is closed asks for never happens. */
function whileOpen<T>(step: () => T) {
  return isPageOpen ? Promise.resolve(step()) : new Promise<T>(() => undefined);
}

beforeEach(async () => {
  dispatched.mockReset();
  isPageOpen = true;
  browser = requestWindow();
  local = new Map<string, unknown>([
    ['persist:root', { softwareKeys: 'encrypted seed' }],
    [SPEND_LEDGER_KEY, 'ledger'],
    ['other', 1],
  ]);
  const { session } = browser.chrome.storage;
  vi.stubGlobal('chrome', {
    ...browser.chrome,
    storage: {
      session: {
        ...session,
        remove: (keys: string | string[]) => whileOpen(() => void session.remove(keys)),
      },
      local: {
        get: () => whileOpen(() => Object.fromEntries(local)),
        remove: (keys: string[]) => whileOpen(() => keys.forEach(name => local.delete(name))),
      },
    },
  });
  await keepRequest('open', {
    frame,
    response: rejection,
    ifUnreadable: null,
    windowId: browser.windowId,
  });
});
afterEach(() => vi.unstubAllGlobals());

function signOut() {
  return renderHook(() => useKeyActions()).result.current.signOut();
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
  expect(dispatched).toHaveBeenCalledTimes(1);
});

test('the wallet is gone while a page that was left has not taken its answer', async () => {
  browser.leaveSite();
  const isDone = vi.fn();
  const done = signOut().then(isDone);
  await settle();
  expect([...local.keys()]).toEqual([SPEND_LEDGER_KEY]);
  expect(isDone).not.toHaveBeenCalled();
  await done;
  expect(browser.stored()).toEqual([]);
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
      keepAnswerOnClose('open', 'sending', {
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
    answerClosedRequests();
    await settle();
    // The other windows of the wallet close as they hear of the removal.
    dispatched.mockImplementation(() => browser.close());
    await signOut();
    await settle();
    expect(browser.answers).toEqual([heard]);
    expect(browser.stored()).toEqual([]);
  }
);
