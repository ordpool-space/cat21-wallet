import { afterEach, describe, expect, test, vi } from 'vitest';

import { sendMessageToOriginatingFrame } from './send-message-to-originating-frame';

const mocks = vi.hoisted(() => ({ loggerError: vi.fn() }));

vi.mock('@shared/logger', () => ({ logger: { error: mocks.loggerError } }));

const message = { id: 'request-id', jsonrpc: '2.0', result: { success: true } };

describe(sendMessageToOriginatingFrame.name, () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test('delivers a response only to the originating document', () => {
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { tabs: { sendMessage } });

    void sendMessageToOriginatingFrame({ documentId: 'DOC-4F2A', tabId: 7 }, message);

    expect(sendMessage).toHaveBeenCalledWith(7, message, { documentId: 'DOC-4F2A' });
  });

  test('an empty documentId sends nothing and logs the drop', async () => {
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { tabs: { sendMessage } });

    await expect(
      sendMessageToOriginatingFrame({ documentId: '', tabId: 7 }, message)
    ).resolves.toBeUndefined();

    expect(sendMessage).not.toHaveBeenCalled();
    expect(mocks.loggerError).toHaveBeenCalledTimes(1);
  });
});
