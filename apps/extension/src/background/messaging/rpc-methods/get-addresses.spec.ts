import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { RpcErrorCode, type RpcRequest, type getAddresses } from '@leather.io/rpc';

import { answerClosedRequests } from '../answer-closed-request';
import { getAddressesHandler } from './get-addresses';

const mocks = vi.hoisted(() => ({
  addWindowRemovedListener: vi.fn(),
  popup: vi.fn(),
  sendMessage: vi.fn(),
  trackRpcRequestSuccess: vi.fn(),
}));

vi.mock('../rpc-message-handler', () => ({
  defineRpcRequestHandler: (method: string, handler: unknown) => [method, handler],
}));

vi.mock('../rpc-helpers', () => ({
  trackRpcRequestError: vi.fn(),
  trackRpcRequestSuccess: mocks.trackRpcRequestSuccess,
}));

vi.mock('@background/popup', () => ({
  popup: mocks.popup,
}));

const frameId = 42;
const documentId = 'DOC-4F2A';
const tabId = 7;
const popupWindowId = 99;
const request: RpcRequest<typeof getAddresses> = {
  jsonrpc: '2.0',
  id: 'req-1',
  method: 'getAddresses',
};

function buildTab(id: number): chrome.tabs.Tab {
  return {
    id,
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
  };
}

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

// The request comes from a child frame (42) of tab 7, not from the top frame.
function buildPort(): chrome.runtime.Port {
  return {
    name: 'test-port',
    sender: {
      documentId,
      frameId,
      url: 'https://app.example.com/embedded',
      tab: buildTab(tabId),
    },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onDisconnect: stubEvent(),
    onMessage: stubEvent(),
  };
}

describe('getAddressesHandler', () => {
  beforeEach(() => {
    const { storage, windows } = requestWindow().chrome;
    vi.stubGlobal('chrome', {
      tabs: { sendMessage: mocks.sendMessage },
      windows: { ...windows, onRemoved: { addListener: mocks.addWindowRemovedListener } },
      storage,
    });
    answerClosedRequests();
    mocks.popup.mockResolvedValue({ id: popupWindowId });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test('passes the requesting frame to the approval popup', async () => {
    const [, handler] = getAddressesHandler;
    await handler(request, buildPort());

    const [{ url }] = mocks.popup.mock.calls[0];
    const urlParams = new URLSearchParams(String(url).split('?')[1]);
    expect(urlParams.get('documentId')).toBe(documentId);
    expect(urlParams.has('frameId')).toBe(false);
    expect(urlParams.get('tabId')).toBe(tabId.toString());
  });

  test('a closed popup rejects to the requesting frame only', async () => {
    const [, handler] = getAddressesHandler;
    await handler(request, buildPort());

    const [onWindowRemoved] = mocks.addWindowRemovedListener.mock.calls[0];
    onWindowRemoved(popupWindowId);

    await vi.waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      expect.objectContaining({
        id: request.id,
        error: expect.objectContaining({ code: RpcErrorCode.USER_REJECTION }),
      }),
      { documentId }
    );
  });
});
