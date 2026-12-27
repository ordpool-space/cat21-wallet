import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

import { CONTENT_SCRIPT_PORT } from '@shared/message-types';
import type * as StartStoredWallet from '@shared/storage/start-stored-wallet';

const answerReturnedDocument = vi.hoisted(() => vi.fn());
vi.mock('./messaging/answer-closed-request', () => ({
  answerReturnedDocument,
  answerClosedRequests: () => undefined,
}));
vi.mock('./messaging/rpc-message-handler', () => ({ rpcMessageHandler: () => undefined }));
vi.mock('./messaging/legacy/legacy-external-message-handler', () => ({
  handleLegacyExternalMethodFormat: () => undefined,
  isLegacyMessage: () => false,
}));
vi.mock('./cat21/install-cat21-nmh-agent', () => ({ installCat21NmhAgent: () => undefined }));

const start = vi.hoisted(() => ({
  startStoredWallet: vi.fn(() => Promise.resolve()),
  noteInstallation: vi.fn(),
}));
vi.mock('@shared/storage/start-stored-wallet', async load => ({
  ...(await load<typeof StartStoredWallet>()),
  ...start,
}));

const installs: ((details: { reason: string }) => void)[] = [];
const connects: ((port: object) => void)[] = [];
/** The session as it stands when the service worker starts: a key, and no id of its unlock. */
const session: Record<string, unknown> = { encryptionKey: 'key', walletUnlocked: true };

beforeAll(async () => {
  const event = { addListener: () => undefined };
  const storage = {
    get: () => Promise.resolve({}),
    set: () => Promise.resolve(),
    remove: () => Promise.resolve(),
  };
  vi.stubGlobal('chrome', {
    contextMenus: { create: () => undefined, removeAll: () => undefined, onClicked: event },
    notifications: { onClicked: event },
    runtime: {
      connectNative: () => undefined,
      getURL: (path: string) => `chrome-extension://ext/${path}`,
      onConnect: { addListener: (listener: (port: object) => void) => connects.push(listener) },
      onInstalled: {
        addListener: (listener: (typeof installs)[number]) => installs.push(listener),
      },
      onMessage: event,
    },
    storage: {
      local: storage,
      session: {
        ...storage,
        get: () => Promise.resolve({ ...session }),
        remove(keys: string[]) {
          for (const key of keys) delete session[key];
          return Promise.resolve();
        },
      },
      onChanged: event,
    },
    tabs: { create: () => Promise.resolve(), onRemoved: event },
    windows: { onRemoved: event },
  });
  await import('./background');
}, 60_000);
beforeEach(() => answerReturnedDocument.mockClear());

const sender = { documentId: 'DOC', frameId: 0, tab: { id: 7 }, url: 'https://site.example/a?b' };
function connect(port: object) {
  const onMessage = { addListener: () => undefined };
  connects.forEach(listener => listener({ onMessage, name: CONTENT_SCRIPT_PORT, sender, ...port }));
}

test('a session whose unlock has no id is locked when the service worker starts', async () => {
  await vi.waitFor(() => expect(session).toEqual({}));
});

test('the stored wallet is compared once when the service worker starts', () => {
  expect(start.startStoredWallet).toHaveBeenCalledTimes(1);
});

test('an installation is noted, an update is not', () => {
  installs.forEach(listener => listener({ reason: 'update' }));
  expect(start.noteInstallation).not.toHaveBeenCalled();
  installs.forEach(listener => listener({ reason: 'install' }));
  expect(start.noteInstallation).toHaveBeenCalledTimes(1);
});

test('a page that connects is named by the browser, with its document and origin', () => {
  connect({});
  expect(answerReturnedDocument.mock.calls).toEqual([
    [{ documentId: 'DOC', tabId: 7 }, 'https://site.example'],
  ]);
});

test.each([
  ['has another name', { name: 'another' }],
  ['has no document', { sender: { ...sender, documentId: undefined } }],
  ['has no origin', { sender: { ...sender, url: undefined } }],
])('a connection that %s gets no kept answer', (_, port) => {
  connect(port);
  expect(answerReturnedDocument).not.toHaveBeenCalled();
});
