import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';

import { RpcErrorCode } from '@leather.io/rpc';

import { RpcErrorMessage } from '@shared/rpc/methods/validation.utils';

import { answerClosedRequests, answerReturnedDocument } from './answer-closed-request';
import { getAddressesHandler } from './rpc-methods/get-addresses';
import { openHandler } from './rpc-methods/open';
import { sendTransferHandler } from './rpc-methods/send-transfer';
import { signMessageHandler } from './rpc-methods/sign-message';
import { signPsbtHandler } from './rpc-methods/sign-psbt';

/** What a site hears for each request that opens a window, when the browser opens none, and
 * when its page was left as the window closed. */

const mocks = vi.hoisted(() => ({ popup: vi.fn() }));
vi.mock('@background/popup', () => ({ popup: mocks.popup }));
// The handlers import the dispatcher that imports every handler.
vi.mock('./rpc-message-handler', () => ({
  defineRpcRequestHandler: <M, H>(method: M, handler: H) => [method, handler] as const,
}));
vi.mock('./rpc-helpers', () => ({
  trackRpcRequestError: vi.fn(),
  trackRpcRequestSuccess: vi.fn(),
}));
vi.mock('@shared/permissions/permission.helpers', () => ({
  getPermissionsByOrigin: () => Promise.resolve(undefined),
  hasRequestedAccountPermission: () => true,
}));
vi.mock('@shared/storage/get-root-state', () => ({
  getRootState: () =>
    Promise.resolve({ appPermissions: { entities: { 'app.example.com': { origin: 'app' } } } }),
  sendMissingStateErrorToTab: vi.fn(),
}));

const id = 'req-1';
const sites = {
  getAddresses: () =>
    getAddressesHandler[1]({ jsonrpc: '2.0', id, method: 'getAddresses' }, port()),
  open: () =>
    openHandler[1]({ jsonrpc: '2.0', id, method: 'open', params: { mode: 'popup' } }, port()),
  signMessage: () =>
    signMessageHandler[1](
      {
        jsonrpc: '2.0',
        id,
        method: 'signMessage',
        params: { message: 'Hello', paymentType: 'p2wpkh' },
      },
      port()
    ),
  sendTransfer: () =>
    sendTransferHandler[1](
      {
        jsonrpc: '2.0',
        id,
        method: 'sendTransfer',
        params: {
          recipients: [{ address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', amount: '1000' }],
          network: 'mainnet',
        },
      },
      port()
    ),
  signPsbt: () =>
    signPsbtHandler[1](
      {
        jsonrpc: '2.0',
        id,
        method: 'signPsbt',
        params: { hex: bytesToHex(new btc.Transaction().toPSBT()) },
      },
      port()
    ),
};

function stubEvent() {
  return {
    addListener: vi.fn(),
    addRules: vi.fn(),
    getRules: vi.fn(),
    hasListener: vi.fn(),
    hasListeners: vi.fn(),
    removeListener: vi.fn(),
    removeRules: vi.fn(),
  };
}

function port(): chrome.runtime.Port {
  return {
    name: 'test-port',
    sender: {
      documentId: 'DOC-4F2A',
      frameId: 0,
      url: 'https://app.example.com/',
      tab: {
        id: 7,
        index: 0,
        pinned: false,
        highlighted: false,
        windowId: 1,
        active: true,
        incognito: false,
        selected: true,
        discarded: false,
        autoDiscardable: true,
        groupId: -1,
      },
    },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onDisconnect: stubEvent(),
    onMessage: stubEvent(),
  };
}

describe.each(Object.entries(sites))('a %s request', (method, ask) => {
  let browser: ReturnType<typeof requestWindow>;
  beforeEach(() => {
    browser = requestWindow();
    vi.stubGlobal('chrome', browser.chrome);
  });
  afterEach(() => vi.unstubAllGlobals());

  test('is answered once when the browser opens no window', async () => {
    mocks.popup.mockRejectedValue(new Error('No window'));
    await ask();
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([
      expect.objectContaining({
        id,
        error: { code: RpcErrorCode.INTERNAL_ERROR, message: RpcErrorMessage.WindowNotOpened },
      }),
    ]);
    expect(browser.stored()).toEqual([]);
  });

  test('hears of no missing window when the browser opened one', async () => {
    mocks.popup.mockResolvedValue({ id: browser.windowId });
    await ask();
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual(
      method === 'open' ? [expect.objectContaining({ result: { success: true } })] : []
    );
  });

  test.skipIf(method === 'open')('hears the rejection once its page is back', async () => {
    mocks.popup.mockResolvedValue({ id: browser.windowId });
    answerClosedRequests();
    await ask();
    browser.leaveSite();
    browser.close();
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([]);
    browser.returnToSite();
    answerReturnedDocument({ documentId: 'DOC-4F2A', tabId: 7 }, 'https://app.example.com');
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([
      expect.objectContaining({
        id,
        error: expect.objectContaining({ code: RpcErrorCode.USER_REJECTION }),
      }),
    ]);
    expect(browser.stored()).toEqual([]);
  });
});

describe('the page that asked', () => {
  it.todo('is named to the window of each method that opens one');
  it.todo('alone hears that its window was closed');
  it.todo('alone hears the answer of a method that needs no window');
});
