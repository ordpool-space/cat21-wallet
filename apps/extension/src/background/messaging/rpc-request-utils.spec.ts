import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';

import { RpcErrorCode, type RpcRequests } from '@leather.io/rpc';

import {
  createConnectingAppMetadataSearchParams,
  createConnectingAppSearchParamsWithLastKnownAccount,
  getOriginatingFrameFromPort,
  listenForPopupClose,
  sendErrorResponseOnUserPopupClose,
  validateRequestParams,
} from './rpc-request-utils';

const mocks = vi.hoisted(() => ({
  getPermissionsByOrigin: vi.fn(),
  sendMessage: vi.fn(),
  addWindowRemovedListener: vi.fn(),
  trackRpcRequestError: vi.fn(),
}));

vi.mock('./rpc-helpers', () => ({
  trackRpcRequestError: mocks.trackRpcRequestError,
}));

vi.mock('@background/popup', () => ({
  popup: vi.fn(),
}));

vi.mock('@shared/permissions/permission.helpers', () => ({
  getPermissionsByOrigin: mocks.getPermissionsByOrigin,
}));

const hostname = 'app.example.com';
const frameId = 42;
const tabId = 7;
const popupWindowId = 99;
const request: RpcRequests = { jsonrpc: '2.0', id: 'req-1', method: 'supportedMethods' };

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

// A content script in a child frame of tab 7 opened the port: `frameId` is that frame.
function buildPort(sender: chrome.runtime.MessageSender): chrome.runtime.Port {
  return {
    name: 'test-port',
    sender,
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onDisconnect: stubEvent(),
    onMessage: stubEvent(),
  };
}

function buildFramePort() {
  return buildPort({ frameId, url: `https://${hostname}/embedded`, tab: buildTab(tabId) });
}

function closePopupWindow(windowId: number) {
  const [listener] = mocks.addWindowRemovedListener.mock.calls[0];
  listener(windowId);
}

describe('rpc-request-utils: answers reach only the requesting frame', () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', {
      tabs: { sendMessage: mocks.sendMessage },
      windows: { onRemoved: { addListener: mocks.addWindowRemovedListener } },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test('reads the frame and the tab of the port sender', () => {
    expect(getOriginatingFrameFromPort(buildFramePort())).toEqual({ frameId, tabId });
  });

  test('a sender without a frameId is the top frame (0)', () => {
    const port = buildPort({ url: `https://${hostname}`, tab: buildTab(tabId) });
    expect(getOriginatingFrameFromPort(port)).toEqual({ frameId: 0, tabId });
  });

  test('preserves the originating frame in popup request metadata', () => {
    const result = createConnectingAppMetadataSearchParams(buildFramePort());

    expect(result.frameId).toBe(frameId);
    expect(result.tabId).toBe(tabId);
    expect(result.urlParams.get('frameId')).toBe(frameId.toString());
    expect(result.urlParams.get('tabId')).toBe(tabId.toString());
  });

  test('closing the popup sends the rejection to the requesting frame only', () => {
    sendErrorResponseOnUserPopupClose({ frameId, tabId, id: popupWindowId, request });

    closePopupWindow(popupWindowId);

    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      expect.objectContaining({
        id: request.id,
        error: expect.objectContaining({ code: RpcErrorCode.USER_REJECTION }),
      }),
      { frameId }
    );
  });

  test('closing another window sends nothing', () => {
    listenForPopupClose({ frameId, tabId, id: popupWindowId, response: { id: 'x' } });

    closePopupWindow(popupWindowId + 1);

    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  test('undefined params are rejected to the requesting frame only', () => {
    const result = validateRequestParams({
      id: request.id,
      method: request.method,
      params: undefined,
      port: buildFramePort(),
      schema: z.object({}),
    });

    expect(result).toEqual({ status: 'failure' });
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      expect.objectContaining({
        error: expect.objectContaining({ code: RpcErrorCode.INVALID_REQUEST }),
      }),
      { frameId }
    );
  });

  test('invalid params are rejected to the requesting frame only', () => {
    const result = validateRequestParams({
      id: request.id,
      method: request.method,
      params: { amount: 'not-a-number' },
      port: buildFramePort(),
      schema: z.object({ amount: z.number() }),
    });

    expect(result).toEqual({ status: 'failure' });
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      expect.objectContaining({
        error: expect.objectContaining({ code: RpcErrorCode.INVALID_PARAMS }),
      }),
      { frameId }
    );
  });
});

describe('rpc-request-utils: the account a request names', () => {
  // The app was last connected with account 0; this request names account 3.
  beforeEach(() => {
    mocks.getPermissionsByOrigin.mockResolvedValue({ accountIndex: 0, fingerprint: 'abcd1234' });
  });

  test('keeps the account index a request names over the last connected one', async () => {
    const { urlParams } = await createConnectingAppSearchParamsWithLastKnownAccount(
      buildFramePort(),
      [['accountIndex', '3']]
    );
    expect(urlParams.getAll('accountIndex')).toEqual(['3']);
    expect(urlParams.get('fingerprint')).toBe('abcd1234');
  });

  test('takes the last connected account when the request names none', async () => {
    const { urlParams } =
      await createConnectingAppSearchParamsWithLastKnownAccount(buildFramePort());
    expect(urlParams.getAll('accountIndex')).toEqual(['0']);
  });
});
