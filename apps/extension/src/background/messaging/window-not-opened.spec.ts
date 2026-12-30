import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { RpcErrorCode } from '@leather.io/rpc';

import { RpcErrorMessage } from '@shared/rpc/methods/validation.utils';

import { answerClosedRequests, answerReturnedDocument } from './answer-closed-request';
import { getAddressesHandler } from './rpc-methods/get-addresses';
import { getInfoHandler } from './rpc-methods/get-info';
import { openHandler } from './rpc-methods/open';
import { sendTransferHandler } from './rpc-methods/send-transfer';
import { signMessageHandler } from './rpc-methods/sign-message';
import { signPsbtHandler } from './rpc-methods/sign-psbt';
import { supportedMethodsHandler } from './rpc-methods/supported-methods';

/** What a site hears for each request that opens a window, when the browser opens none, and
 * when its page was left as the window closed; and which page the window and the answers belong
 * to, for every method of the wallet. */

const mocks = vi.hoisted(() => ({ popup: vi.fn() }));
vi.mock('@background/popup', () => ({ popup: mocks.popup }));
// The handlers import the dispatcher that imports every handler.
vi.mock('./rpc-message-handler', () => ({
  defineRpcRequestHandler: <M, H>(method: M, handler: H) => [method, handler] as const,
}));
vi.mock('./rpc-helpers', () => ({
  trackRpcRequestError: vi.fn(),
  trackRpcRequestSuccess: vi.fn(),
}));
vi.mock('./connected-sites', () => ({ connectionOf: () => Promise.resolve(null) }));

const id = 'req-1';
const sites = {
  getAddresses: () =>
    getAddressesHandler[1]({ jsonrpc: '2.0', id, method: 'getAddresses' }, port()),
  open: () =>
    openHandler[1]({ jsonrpc: '2.0', id, method: 'open', params: { mode: 'popup' } }, port()),
  signMessage: () =>
    signMessageHandler[1](
      {
        jsonrpc: '2.0',
        id,
        method: 'signMessage',
        params: { message: 'Hello', paymentType: 'p2wpkh' },
      },
      port()
    ),
  sendTransfer: () =>
    sendTransferHandler[1](
      {
        jsonrpc: '2.0',
        id,
        method: 'sendTransfer',
        params: {
          recipients: [{ address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', amount: '1000' }],
          network: 'mainnet',
        },
      },
      port()
    ),
  signPsbt: () =>
    signPsbtHandler[1](
      {
        jsonrpc: '2.0',
        id,
        method: 'signPsbt',
        params: { hex: bytesToHex(new btc.Transaction().toPSBT()) },
      },
      port()
    ),
};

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
    sender: {
      documentId: 'DOC-4F2A',
      // A child frame, not the top one.
      frameId: 42,
      url: 'https://app.example.com/',
      tab: {
        id: 7,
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
      },
    },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onDisconnect: stubEvent(),
    onMessage: stubEvent(),
  };
}

describe.each(Object.entries(sites))('a %s request', (method, ask) => {
  let browser: ReturnType<typeof requestWindow>;
  beforeEach(() => {
    browser = requestWindow();
    vi.stubGlobal('chrome', browser.chrome);
  });
  afterEach(() => vi.unstubAllGlobals());

  test('is answered once when the browser opens no window', async () => {
    mocks.popup.mockRejectedValue(new Error('No window'));
    await ask();
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([
      expect.objectContaining({
        id,
        error: { code: RpcErrorCode.INTERNAL_ERROR, message: RpcErrorMessage.WindowNotOpened },
      }),
    ]);
    expect(browser.stored()).toEqual([]);
  });

  test('hears of no missing window when the browser opened one', async () => {
    mocks.popup.mockResolvedValue({ id: browser.windowId });
    await ask();
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual(
      method === 'open' ? [expect.objectContaining({ result: { success: true } })] : []
    );
  });

  test.skipIf(method === 'open')('hears the rejection once its page is back', async () => {
    mocks.popup.mockResolvedValue({ id: browser.windowId });
    answerClosedRequests();
    await ask();
    browser.leaveSite();
    browser.close();
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([]);
    browser.returnToSite();
    answerReturnedDocument({ documentId: 'DOC-4F2A', tabId: 7 }, 'https://app.example.com');
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([
      expect.objectContaining({
        id,
        error: expect.objectContaining({ code: RpcErrorCode.USER_REJECTION }),
      }),
    ]);
    expect(browser.stored()).toEqual([]);
  });
});

describe('a PSBT of version 2', () => {
  let browser: ReturnType<typeof requestWindow>;
  beforeEach(() => {
    browser = requestWindow();
    vi.stubGlobal('chrome', browser.chrome);
    mocks.popup.mockReset().mockResolvedValue({ id: browser.windowId });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Its records as they are written: key length, key, value length, value. */
  const amountOfOutput = '010308e803000000000000';
  const indexOfInput = '010f0400000000';
  function psbt() {
    const key = new Uint8Array(32).fill(1);
    const { script, tapInternalKey } = btc.p2tr(btc.utils.pubSchnorr(key));
    const witnessUtxo = { script, amount: 6_000n };
    const parent = new btc.Transaction();
    parent.addInput({ txid: 'ee'.repeat(32), index: 0, witnessUtxo, tapInternalKey });
    parent.addOutput({ script, amount: 5_000n });
    parent.sign(key);
    parent.finalize();
    const tx = new btc.Transaction();
    tx.addInput({ txid: parent.id, index: 0, nonWitnessUtxo: parent.extract() });
    tx.addOutput({ script, amount: 1_000n });
    return bytesToHex(tx.toPSBT(2));
  }
  function ask(hex: string) {
    return signPsbtHandler[1]({ jsonrpc: '2.0', id, method: 'signPsbt', params: { hex } }, port());
  }

  test('opens the window when nothing is missing', async () => {
    await ask(psbt());
    await vi.waitFor(() => expect(mocks.popup).toHaveBeenCalledTimes(1));
    expect(browser.answers).toEqual([]);
  });

  test.each([
    ['an output without an amount', amountOfOutput, ''],
    ['an input without the index of its output', indexOfInput, ''],
    ['an input whose parent has no such output', indexOfInput, '010f0407000000'],
  ])('opens none for %s, and the site hears it', async (_, record, instead) => {
    const hex = psbt();
    expect(hex.split(record)).toHaveLength(2);
    await ask(hex.replace(record, instead));
    await vi.waitFor(() =>
      expect(browser.answers).toEqual([
        expect.objectContaining({
          id,
          error: { code: RpcErrorCode.INVALID_PARAMS, message: 'Invalid PSBT hex' },
        }),
      ])
    );
    expect(mocks.popup).not.toHaveBeenCalled();
  });
});

describe('the page that asked', () => {
  const sendMessage = vi.fn(() => Promise.resolve());
  let browser: ReturnType<typeof requestWindow>;
  beforeEach(() => {
    browser = requestWindow();
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      runtime: { ...browser.chrome.runtime, getManifest: () => ({ version: '1.2.3' }) },
      tabs: { ...browser.chrome.tabs, sendMessage },
    });
    sendMessage.mockClear();
    mocks.popup.mockReset().mockResolvedValue({ id: browser.windowId });
  });
  afterEach(() => vi.unstubAllGlobals());

  test.each(Object.entries(sites))('is named to the window of %s', async (_, ask) => {
    await ask();
    await new Promise(resolve => setTimeout(resolve));
    expect(mocks.popup).toHaveBeenCalledTimes(1);
    const [{ url }] = mocks.popup.mock.calls[0];
    const params = new URLSearchParams(String(url).split('?')[1]);
    expect(params.get('documentId')).toBe('DOC-4F2A');
    expect(params.get('tabId')).toBe('7');
    expect(params.has('frameId')).toBe(false);
  });

  test.each(Object.entries(sites).filter(([method]) => method !== 'open'))(
    'alone hears that the window of %s was closed',
    async (_, ask) => {
      answerClosedRequests();
      await ask();
      expect(sendMessage).not.toHaveBeenCalled();
      browser.close();
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
      expect(sendMessage.mock.calls).toEqual([
        [
          7,
          expect.objectContaining({
            id,
            error: expect.objectContaining({ code: RpcErrorCode.USER_REJECTION }),
          }),
          { documentId: 'DOC-4F2A' },
        ],
      ]);
    }
  );

  // `open` is answered as its window is there; the other two open none.
  test.each<[string, () => unknown]>([
    ['open', sites.open],
    ['getInfo', () => getInfoHandler[1]({ jsonrpc: '2.0', id, method: 'getInfo' }, port())],
    [
      'supportedMethods',
      () => supportedMethodsHandler[1]({ jsonrpc: '2.0', id, method: 'supportedMethods' }, port()),
    ],
  ])('alone hears the answer to %s', async (_, ask) => {
    await ask();
    expect(sendMessage.mock.calls).toEqual([
      [7, expect.objectContaining({ id, result: expect.anything() }), { documentId: 'DOC-4F2A' }],
    ]);
  });
});
