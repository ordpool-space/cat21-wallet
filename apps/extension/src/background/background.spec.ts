import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

import { CONTENT_SCRIPT_PORT } from '@shared/message-types';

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

const connects: ((port: object) => void)[] = [];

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
      onInstalled: event,
      onMessage: event,
    },
    storage: { local: storage, session: storage, onChanged: event },
    tabs: { onRemoved: event },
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
