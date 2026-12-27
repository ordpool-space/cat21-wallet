import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  ExternalMethods,
  type LegacyMessageFromContentScript,
  MESSAGE_SOURCE,
} from '@shared/message-types';

import { handleLegacyExternalMethodFormat } from './legacy-external-message-handler';

const mocks = vi.hoisted(() => ({
  addTabRemovedListener: vi.fn(),
  addWindowRemovedListener: vi.fn(),
  popup: vi.fn(),
  sendMessage: vi.fn(),
}));

vi.mock('@background/background-analytics', () => ({
  queueAnalyticsRequest: vi.fn(),
}));

vi.mock('@background/popup', () => ({
  popup: mocks.popup,
}));

vi.mock('@shared/permissions/permission.helpers', () => ({
  getPermissionsByOrigin: vi.fn().mockResolvedValue(undefined),
}));

const frameId = 42;
const documentId = 'DOC-4F2A';
const tabId = 7;
const popupWindowId = 99;
const payload = 'request-token';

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

// The legacy request comes from a child frame (42) of tab 7, not from the top frame.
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

const psbtRequest: LegacyMessageFromContentScript = {
  method: ExternalMethods.psbtRequest,
  payload,
  source: MESSAGE_SOURCE,
};

describe(handleLegacyExternalMethodFormat.name, () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', {
      tabs: {
        sendMessage: mocks.sendMessage,
        onRemoved: { addListener: mocks.addTabRemovedListener },
      },
      windows: { onRemoved: { addListener: mocks.addWindowRemovedListener } },
    });
    mocks.popup.mockResolvedValue({ id: popupWindowId });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test('passes the requesting frame to the approval popup', async () => {
    await handleLegacyExternalMethodFormat(psbtRequest, buildPort());

    const [{ url }] = mocks.popup.mock.calls[0];
    const urlParams = new URLSearchParams(String(url).split('?')[1]);
    expect(urlParams.get('documentId')).toBe(documentId);
    expect(urlParams.has('frameId')).toBe(false);
  });

  test('a closed popup cancels to the requesting frame only', async () => {
    await handleLegacyExternalMethodFormat(psbtRequest, buildPort());

    const [onWindowRemoved] = mocks.addWindowRemovedListener.mock.calls[0];
    onWindowRemoved(popupWindowId);

    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      expect.objectContaining({ method: ExternalMethods.psbtResponse, source: MESSAGE_SOURCE }),
      { documentId }
    );
  });

  test.todo('answers a message without an id once, to its page only, and opens no window');
});
