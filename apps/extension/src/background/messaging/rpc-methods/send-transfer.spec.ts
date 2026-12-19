import { beforeEach, describe, expect, test, vi } from 'vitest';

import { sendTransferHandler } from './send-transfer';

const mocks = vi.hoisted(() => ({
  createParams: vi.fn(),
}));

// The handler module imports the dispatcher that imports every handler; the
// definition helper is all this spec needs from it.
vi.mock('../rpc-message-handler', () => ({
  defineRpcRequestHandler: <M, H>(method: M, handler: H) => [method, handler] as const,
}));

vi.mock('../rpc-helpers', () => ({
  trackRpcRequestError: vi.fn(),
  trackRpcRequestSuccess: vi.fn(),
}));

vi.mock('@shared/messaging/send-message-to-originating-frame', () => ({
  sendMessageToOriginatingFrame: vi.fn(),
}));

vi.mock('../rpc-request-utils', () => ({
  createConnectingAppSearchParamsWithLastKnownAccount: mocks.createParams,
  getOriginatingFrameFromPort: () => ({ documentId: 'DOC-4F2A', tabId: 7 }),
  sendErrorResponseOnUserPopupClose: vi.fn(),
  triggerRequestPopupWindowOpen: () => Promise.resolve({ id: 1 }),
}));

const [, handle] = sendTransferHandler;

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
    sender: { documentId: 'DOC-4F2A', frameId: 0, url: 'https://app.example.com/' },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onDisconnect: stubEvent(),
    onMessage: stubEvent(),
  };
}

describe('sendTransfer', () => {
  beforeEach(() => {
    mocks.createParams.mockReset();
    mocks.createParams.mockResolvedValue({
      urlParams: new URLSearchParams(),
      documentId: 'DOC-4F2A',
      tabId: 7,
    });
  });

  test('passes account 0 on as the account index, like any other account', async () => {
    await handle(
      {
        jsonrpc: '2.0',
        id: 'req-1',
        method: 'sendTransfer',
        params: {
          recipients: [{ address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', amount: '1000' }],
          network: 'mainnet',
          account: 0,
        },
      },
      port()
    );
    const requestParams = mocks.createParams.mock.calls[0]?.[1];
    expect(requestParams).toContainEqual(['accountIndex', '0']);
  });
});
