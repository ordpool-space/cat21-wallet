import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { RpcErrorCode } from '@leather.io/rpc';

import { ExternalMethods, MESSAGE_SOURCE } from '@shared/message-types';

import {
  handleLegacyExternalMethodFormat,
  isLegacyMessage,
} from './legacy-external-message-handler';

const mocks = vi.hoisted(() => ({
  addWindowRemovedListener: vi.fn(),
  popup: vi.fn(),
  sendMessage: vi.fn(),
}));

vi.mock('@background/popup', () => ({
  popup: mocks.popup,
}));

const frameId = 42;
const documentId = 'DOC-4F2A';
const tabId = 7;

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

describe(handleLegacyExternalMethodFormat.name, () => {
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

  test.each([
    ExternalMethods.psbtRequest,
    ExternalMethods.authenticationRequest,
    ExternalMethods.transactionRequest,
    ExternalMethods.signatureRequest,
    ExternalMethods.structuredDataSignatureRequest,
    // A method of `request()`, sent without its id.
    'signPsbt',
    undefined,
  ])(
    'answers a %s message without an id once, to its page only, and opens no window',
    async method => {
      expect(isLegacyMessage({ method, payload: 'request-token', source: MESSAGE_SOURCE })).toBe(
        true
      );
      await handleLegacyExternalMethodFormat(buildPort());

      expect(mocks.sendMessage.mock.calls).toEqual([
        [
          tabId,
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: RpcErrorCode.INVALID_REQUEST, message: 'A request needs an id.' },
          },
          { documentId },
        ],
      ]);
      expect(mocks.popup).not.toHaveBeenCalled();
      expect(mocks.addWindowRemovedListener).not.toHaveBeenCalled();
    }
  );
});
