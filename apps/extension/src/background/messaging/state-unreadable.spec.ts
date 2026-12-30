/**
 * @test-kind integration
 * Real:   the handlers of a site's requests, the step the dispatcher runs them in, the read of
 *         the connection of the site
 * Faked:  chrome.storage and chrome.tabs, the window that would open, the analytics
 * Proves: a site is answered when the stored state cannot be read, and no window opens; the one
 *         request that reads none opens its window
 */
import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcErrorCode, type RpcRequests } from '@leather.io/rpc';

import { answerUnconnected } from './answer-unconnected';
import { answerUnreadableState } from './answer-unreadable-state';
import { getAddressesHandler } from './rpc-methods/get-addresses';
import { openHandler } from './rpc-methods/open';
import { sendTransferHandler } from './rpc-methods/send-transfer';
import { signMessageHandler } from './rpc-methods/sign-message';
import { signPsbtHandler } from './rpc-methods/sign-psbt';
import { supportedMethodsHandler } from './rpc-methods/supported-methods';

const mocks = vi.hoisted(() => ({ popup: vi.fn(), answer: vi.fn() }));
vi.mock('@background/popup', () => ({ popup: mocks.popup }));
// The handlers import the dispatcher that imports every handler.
vi.mock('./rpc-message-handler', () => ({
  defineRpcRequestHandler: <M, H>(method: M, handler: H) => [method, handler] as const,
}));
vi.mock('./rpc-helpers', () => ({
  trackRpcRequestError: vi.fn(),
  trackRpcRequestSuccess: vi.fn(),
}));

const id = 'req-1';
/** The ones that read the connection of the site first. */
const requests: RpcRequests[] = [
  { jsonrpc: '2.0', id, method: 'open', params: { mode: 'popup' } },
  {
    jsonrpc: '2.0',
    id,
    method: 'signMessage',
    params: { message: 'Hello', paymentType: 'p2wpkh' },
  },
  {
    jsonrpc: '2.0',
    id,
    method: 'signPsbt',
    params: { hex: bytesToHex(new btc.Transaction().toPSBT()) },
  },
  {
    jsonrpc: '2.0',
    id,
    method: 'sendTransfer',
    params: {
      recipients: [{ address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', amount: '1000' }],
      network: 'mainnet',
    },
  },
  { jsonrpc: '2.0', id, method: 'supportedMethods' },
];

function askFrom(request: RpcRequests) {
  const event = { addListener: vi.fn() };
  const port = {
    name: 'test-port',
    sender: { documentId: 'DOC-4F2A', frameId: 0, url: 'https://app.example.com/', tab: { id: 7 } },
    onDisconnect: event,
    onMessage: event,
  };
  const handlers = new Map<string, (asked: any, from: any) => Promise<void> | void>([
    getAddressesHandler,
    openHandler,
    signMessageHandler,
    signPsbtHandler,
    sendTransferHandler,
    supportedMethodsHandler,
  ]);
  return answerUnreadableState(request, port as any, () =>
    answerUnconnected(request, port as any, () => handlers.get(request.method)?.(request, port))
  );
}

function store(get: () => Promise<Record<string, unknown>>) {
  const browser = requestWindow();
  vi.stubGlobal('chrome', {
    ...browser.chrome,
    storage: { ...browser.chrome.storage, local: { get } },
    tabs: { sendMessage: mocks.answer, onRemoved: { addListener: vi.fn() } },
  });
  return browser;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.answer.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllGlobals());

describe.each(requests.map(request => [request.method, request] as const))(
  'a %s request',
  (_method, request) => {
    it.each([
      ['cannot be read', () => Promise.reject(new Error('IO error'))],
      ['is no state', () => Promise.resolve({ 'persist:root': 'corrupt' })],
      [
        'has wallets of another shape',
        () => Promise.resolve({ 'persist:root': { wallets: 'corrupt' } }),
      ],
    ])('is answered when the stored state %s', async (_name, get) => {
      store(get);
      await askFrom(request);
      expect(mocks.answer.mock.calls).toEqual([
        [
          7,
          expect.objectContaining({
            id,
            error: {
              code: RpcErrorCode.INTERNAL_ERROR,
              message: 'The wallet could not read its own state. Try again.',
            },
          }),
          { documentId: 'DOC-4F2A' },
        ],
      ]);
      expect(mocks.popup).not.toHaveBeenCalled();
    });
  }
);

it('getAddresses asks for no stored state: its window opens, and shows what is wrong', async () => {
  const get = vi.fn(() => Promise.reject(new Error('IO error')));
  const browser = store(get);
  mocks.popup.mockResolvedValue({ id: browser.windowId });
  await askFrom({ jsonrpc: '2.0', id, method: 'getAddresses' });
  expect(mocks.popup).toHaveBeenCalledTimes(1);
  // Kept for the answer when the window is closed.
  await vi.waitFor(() => expect(browser.stored()).toHaveLength(1));
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

it('without a stored state "open" hears that its site is not connected', async () => {
  store(() => Promise.resolve({}));
  await askFrom(requests[0]);
  expect(mocks.answer.mock.calls[0][1]).toMatchObject({
    error: {
      code: RpcErrorCode.UNAUTHENTICATED,
      message: 'This site is not connected. Call getAddresses first.',
    },
  });
});
