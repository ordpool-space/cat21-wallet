import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';

import { RpcErrorCode, type RpcRequests } from '@leather.io/rpc';

import {
  answerDelivered,
  readRequestEnd,
  requestKeyParam,
  takeAnswer,
  takeApproval,
} from '@shared/messaging/answer-on-window-close';
import { RouteUrls } from '@shared/route-urls';
import { RpcErrorMessage } from '@shared/rpc/methods/validation.utils';

import { answerClosedRequests } from './answer-closed-request';
import {
  createConnectingAppMetadataSearchParams,
  createConnectingAppSearchParamsWithLastKnownAccount,
  getOriginatingFrameFromPort,
  listenForPopupClose,
  openRequestToApprove,
  originatingFrameOf,
  sendErrorResponseOnUserPopupClose,
  validateRequestParams,
} from './rpc-request-utils';

const mocks = vi.hoisted(() => ({
  getPermissionsByOrigin: vi.fn(),
  sendMessage: vi.fn(),
  addWindowRemovedListener: vi.fn(),
  popup: vi.fn(),
  trackRpcRequestError: vi.fn(),
}));

vi.mock('./rpc-helpers', () => ({
  trackRpcRequestError: mocks.trackRpcRequestError,
}));

vi.mock('@background/popup', () => ({
  popup: mocks.popup,
}));

vi.mock('@shared/permissions/permission.helpers', () => ({
  getPermissionsByOrigin: mocks.getPermissionsByOrigin,
}));

const hostname = 'app.example.com';
const frameId = 42;
const documentId = 'DOC-4F2A';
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

// A content script in a child frame of tab 7 opened the port: `frameId` is that frame and
// `documentId` the document loaded in it.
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
  return buildPort({
    documentId,
    frameId,
    url: `https://${hostname}/embedded`,
    tab: buildTab(tabId),
  });
}

function closePopupWindow(windowId: number) {
  const [listener] = mocks.addWindowRemovedListener.mock.calls[0];
  listener(windowId);
}

describe('rpc-request-utils: answers reach only the requesting frame', () => {
  let browser: ReturnType<typeof requestWindow>;

  beforeEach(() => {
    browser = requestWindow(popupWindowId);
    vi.stubGlobal('chrome', {
      tabs: { sendMessage: mocks.sendMessage },
      windows: {
        ...browser.chrome.windows,
        onRemoved: { addListener: mocks.addWindowRemovedListener },
      },
      storage: browser.chrome.storage,
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test('reads the document and the tab of the port sender', () => {
    expect(getOriginatingFrameFromPort(buildFramePort())).toEqual({ documentId, tabId });
  });

  test('a sender without a documentId has no frame to answer and throws', () => {
    const port = buildPort({ frameId: 0, url: `https://${hostname}`, tab: buildTab(tabId) });
    expect(() => getOriginatingFrameFromPort(port)).toThrow('documentId');
  });

  test('preserves the originating document in popup request metadata', () => {
    const result = createConnectingAppMetadataSearchParams(buildFramePort());

    expect(result.documentId).toBe(documentId);
    expect(result.tabId).toBe(tabId);
    expect(result.urlParams.get('documentId')).toBe(documentId);
    expect(result.urlParams.has('frameId')).toBe(false);
    expect(result.urlParams.get('tabId')).toBe(tabId.toString());
  });

  test('closing the popup sends the rejection to the requesting frame only', async () => {
    answerClosedRequests();
    sendErrorResponseOnUserPopupClose({ documentId, tabId, id: popupWindowId, request });

    browser.close();
    closePopupWindow(popupWindowId);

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

  test('closing the popup sends the rejection when the session storage takes none', async () => {
    browser.failWrites(1);
    sendErrorResponseOnUserPopupClose({ documentId, tabId, id: popupWindowId, request });
    await vi.waitFor(() => expect(mocks.addWindowRemovedListener).toHaveBeenCalledTimes(1));

    closePopupWindow(popupWindowId);

    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      expect.objectContaining({
        error: expect.objectContaining({ code: RpcErrorCode.USER_REJECTION }),
      }),
      { documentId }
    );
  });

  test('closing another window sends nothing', () => {
    listenForPopupClose({ documentId, tabId, id: popupWindowId, response: { id: 'x' } });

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
      { documentId }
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
      { documentId }
    );
  });
});

describe(originatingFrameOf.name, () => {
  const url = `https://${hostname}/embedded`;

  test('a complete sender names its document and tab', () => {
    expect(originatingFrameOf({ documentId, frameId, url, tab: buildTab(tabId) })).toEqual({
      documentId,
      tabId,
    });
  });

  test('the top frame (frameId 0) is a complete sender', () => {
    expect(originatingFrameOf({ documentId, frameId: 0, url, tab: buildTab(tabId) })).toEqual({
      documentId,
      tabId,
    });
  });

  test('a sender without a documentId is dropped', () => {
    expect(originatingFrameOf({ frameId, url, tab: buildTab(tabId) })).toBeNull();
  });

  test('a sender without a frameId is dropped', () => {
    expect(originatingFrameOf({ documentId, url, tab: buildTab(tabId) })).toBeNull();
  });

  test('a sender without a tab is dropped', () => {
    expect(originatingFrameOf({ documentId, frameId, url })).toBeNull();
  });

  test('a missing sender is dropped', () => {
    expect(originatingFrameOf(undefined)).toBeNull();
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

describe('a window that closes before its rejection is stored', () => {
  let browser: ReturnType<typeof requestWindow>;
  beforeEach(() => {
    browser = requestWindow(popupWindowId);
    vi.stubGlobal('chrome', browser.chrome);
    answerClosedRequests();
  });
  afterEach(() => vi.unstubAllGlobals());

  async function expectOneRejection() {
    await vi.waitFor(() => expect(browser.stored()).toEqual([]));
    await vi.waitFor(() => expect(browser.answers).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([
      expect.objectContaining({
        id: request.id,
        error: expect.objectContaining({ code: RpcErrorCode.USER_REJECTION }),
      }),
    ]);
    expect(browser.stored()).toEqual([]);
  }

  test('is answered once when it closes before the background knows its id', async () => {
    browser.close();
    await new Promise(resolve => setTimeout(resolve));
    sendErrorResponseOnUserPopupClose({ documentId, tabId, id: popupWindowId, request });
    await expectOneRejection();
  });

  test('is answered once when it closes while the rejection is written', async () => {
    const { session } = browser.chrome.storage;
    const written = Promise.withResolvers<void>();
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      storage: {
        session: {
          ...session,
          async set(items: Record<string, unknown>) {
            await written.promise;
            await session.set(items);
          },
        },
      },
    });
    sendErrorResponseOnUserPopupClose({ documentId, tabId, id: popupWindowId, request });
    browser.close();
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([]);
    written.resolve();
    await expectOneRejection();
  });

  test('is answered once when the rejection is written while the storage is read', async () => {
    const { session } = browser.chrome.storage;
    const heldRead = Promise.withResolvers<void>();
    let reads = 0;
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      storage: {
        session: {
          ...session,
          async get(key: string | null) {
            const read = ++reads;
            const stored = await session.get(key);
            if (read === 1) await heldRead.promise;
            return stored;
          },
        },
      },
    });
    // The storage is read, and the rejection is not there yet.
    browser.close();
    await vi.waitFor(() => expect(reads).toBe(1));
    sendErrorResponseOnUserPopupClose({ documentId, tabId, id: popupWindowId, request });
    await vi.waitFor(() => expect(browser.stored()).toHaveLength(1));
    heldRead.resolve();
    await expectOneRejection();
  });

  test('is kept with its window at once, so a start of the background leaves it open', async () => {
    const { session } = browser.chrome.storage;
    let writes = 0;
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      storage: {
        session: {
          ...session,
          set: (items: Record<string, unknown>) =>
            ++writes === 1 ? session.set(items) : Promise.reject(new Error('No storage')),
        },
      },
    });
    sendErrorResponseOnUserPopupClose({ documentId, tabId, id: popupWindowId, request });
    await vi.waitFor(() => expect(writes).toBe(2));
    browser.stopBackground();
    answerClosedRequests();
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([]);
    expect(browser.stored()).toHaveLength(1);
  });

  test('is answered once when it closes right as the rejection is stored', async () => {
    sendErrorResponseOnUserPopupClose({ documentId, tabId, id: popupWindowId, request });
    browser.close();
    await expectOneRejection();
  });
});

describe(openRequestToApprove.name, () => {
  let browser: ReturnType<typeof requestWindow>;
  const keys: string[] = [];
  beforeEach(() => {
    keys.length = 0;
    browser = requestWindow(popupWindowId);
    vi.stubGlobal('chrome', browser.chrome);
    answerClosedRequests();
    mocks.popup.mockReset();
    mocks.popup.mockImplementation(({ url }: { url: string }) => {
      keys.push(new URLSearchParams(url.split('?')[1]).get(requestKeyParam) ?? '');
      return Promise.resolve({ id: popupWindowId });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  function open(id = request.id) {
    return openRequestToApprove({
      path: RouteUrls.RpcSignPsbt,
      urlParams: new URLSearchParams({ requestId: id }),
      documentId,
      tabId,
      request: { ...request, id },
    });
  }
  const rejected = expect.objectContaining({
    id: request.id,
    error: expect.objectContaining({ code: RpcErrorCode.USER_REJECTION }),
  });
  function settle() {
    return new Promise(resolve => setTimeout(resolve));
  }

  test('keeps the request before its window opens', async () => {
    const endsAtOpening: unknown[] = [];
    mocks.popup.mockImplementation(async ({ url }: { url: string }) => {
      const key = new URLSearchParams(url.split('?')[1]).get(requestKeyParam) ?? '';
      endsAtOpening.push(await readRequestEnd(key));
      return { id: popupWindowId };
    });
    await open();
    expect(endsAtOpening).toEqual([null]);
  });

  test('opens no window before the storage has the request', async () => {
    const { session } = browser.chrome.storage;
    const written = Promise.withResolvers<void>();
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      storage: {
        session: {
          ...session,
          async set(items: Record<string, unknown>) {
            await written.promise;
            await session.set(items);
          },
        },
      },
    });
    const opening = open();
    await settle();
    expect(mocks.popup).not.toHaveBeenCalled();
    written.resolve();
    await opening;
    expect(mocks.popup).toHaveBeenCalledTimes(1);
  });

  test('keeps two requests with one id of one document apart', async () => {
    await open();
    await open();
    expect(new Set(keys).size).toBe(2);
    expect(keys).not.toContain('');
  });

  test('is answered once when its window is gone before the browser named it', async () => {
    mocks.popup.mockImplementation(() => {
      browser.close();
      return Promise.resolve({ id: popupWindowId });
    });
    await open();
    await settle();
    expect(browser.answers).toEqual([rejected]);
    expect(browser.stored()).toEqual([]);
  });

  test('is not answered by a start of the background while its window is opened', async () => {
    const opened = Promise.withResolvers<{ id: number }>();
    mocks.popup.mockReturnValue(opened.promise);
    const opening = open();
    await settle();
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([]);
    opened.resolve({ id: popupWindowId });
    await opening;
    browser.close();
    await settle();
    expect(browser.answers).toEqual([rejected]);
  });

  test('is answered and removed when the browser opens no window', async () => {
    mocks.popup.mockRejectedValue(new Error('No window'));
    await open();
    await settle();
    expect(browser.answers).toEqual([
      expect.objectContaining({
        id: request.id,
        error: { code: RpcErrorCode.INTERNAL_ERROR, message: RpcErrorMessage.WindowNotOpened },
      }),
    ]);
    expect(browser.stored()).toEqual([]);
  });

  test('is answered when its window could not be stored', async () => {
    mocks.popup.mockImplementation(() => {
      browser.failWrites(1);
      return Promise.resolve({ id: popupWindowId });
    });
    await open();
    browser.close();
    await settle();
    expect(browser.answers).toEqual([rejected]);
  });

  test('is answered when it could not be kept', async () => {
    browser.failWrites(1);
    await open();
    expect(await readRequestEnd(keys[0])).toBe('gone');
    browser.close();
    await settle();
    expect(browser.answers).toEqual([rejected]);
  });

  // Every request opens a window of its own. The notes keep two apart also under one window id.
  describe('two requests under one window id', () => {
    const approval = { kind: 'answer' as const, response: 'approved' };
    function rejectionOf(id: string) {
      return expect.objectContaining({
        id,
        error: expect.objectContaining({ code: RpcErrorCode.USER_REJECTION }),
      });
    }
    beforeEach(async () => {
      await open('first');
      await open('second');
    });

    test('have an approval each', async () => {
      expect(await takeApproval(keys[0], approval)).toBeNull();
      expect(await readRequestEnd(keys[1])).toBeNull();
      expect(await takeApproval(keys[1], approval)).toBeNull();
    });

    test('the answer of the first leaves the second open, which is answered on close', async () => {
      expect(await takeAnswer(keys[0], 'answer')).toBe(true);
      await answerDelivered(keys[0]);
      expect(await readRequestEnd(keys[0])).toBe('answered');
      expect(await readRequestEnd(keys[1])).toBeNull();
      expect(browser.answers).toEqual([]);

      browser.close();
      await vi.waitFor(() => expect(browser.stored()).toEqual([]));
      expect(browser.answers).toEqual([rejectionOf('second')]);
    });

    test('are answered once each when the window closes with both open', async () => {
      browser.close();
      // The event reaches a restarted service worker, too.
      browser.close();
      await vi.waitFor(() => expect(browser.stored()).toEqual([]));
      await settle();
      expect(browser.answers).toHaveLength(2);
      expect(browser.answers).toEqual(
        expect.arrayContaining([rejectionOf('first'), rejectionOf('second')])
      );
    });
  });
});
