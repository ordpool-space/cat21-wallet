import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { RpcErrorCode } from '@leather.io/rpc';

import { getAddressesHandler } from './rpc-methods/get-addresses';
import { sendTransferHandler } from './rpc-methods/send-transfer';
import { signMessageHandler } from './rpc-methods/sign-message';
import { signPsbtHandler } from './rpc-methods/sign-psbt';

/** The network a site names: one of the wallet's, or the request is refused. */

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
vi.mock('@shared/permissions/permission.helpers', () => ({
  getPermissionsByOrigin: () => Promise.resolve(undefined),
  hasRequestedAccountPermission: () => true,
}));

const id = 'req-1';
const regtestAddress = 'bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080';
const mainnetAddress = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';

const sites = {
  getAddresses: (network: string) =>
    getAddressesHandler[1](
      { jsonrpc: '2.0', id, method: 'getAddresses', params: { network } },
      port()
    ),
  signMessage: (network: string) =>
    signMessageHandler[1](
      {
        jsonrpc: '2.0',
        id,
        method: 'signMessage',
        params: { message: 'Hello', paymentType: 'p2wpkh', network },
      },
      port()
    ),
  sendTransfer: (network: string) =>
    sendTransferHandler[1](
      {
        jsonrpc: '2.0',
        id,
        method: 'sendTransfer',
        params: {
          recipients: [
            {
              address:
                network === 'devnet' || network === 'regtest' ? regtestAddress : mainnetAddress,
              amount: '1000',
            },
          ],
          network,
        },
      },
      port()
    ),
  signPsbt: (network: string) =>
    signPsbtHandler[1](
      {
        jsonrpc: '2.0',
        id,
        method: 'signPsbt',
        params: { hex: bytesToHex(new btc.Transaction().toPSBT()), network },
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
      frameId: 0,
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

describe.each(Object.entries(sites))('a %s request', (_method, ask) => {
  let browser: ReturnType<typeof requestWindow>;
  beforeEach(() => {
    browser = requestWindow();
    vi.stubGlobal('chrome', browser.chrome);
    mocks.popup.mockReset().mockResolvedValue({ id: browser.windowId });
  });
  afterEach(() => vi.unstubAllGlobals());

  test.each(['sbtcTestnet', 'sbtcDevenv', 'Mainnet', 'constructor', 'https://node.example.org'])(
    'for a network the wallet does not have is refused, and no window opens: %s',
    async network => {
      await ask(network);
      await new Promise(resolve => setTimeout(resolve));
      expect(browser.answers).toEqual([
        expect.objectContaining({
          id,
          error: expect.objectContaining({ code: RpcErrorCode.INVALID_PARAMS }),
        }),
      ]);
      expect(mocks.popup).not.toHaveBeenCalled();
      expect(browser.stored()).toEqual([]);
    }
  );

  test.each(['mainnet', 'devnet', 'regtest'])('opens its window for %s', async network => {
    await ask(network);
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([]);
    expect(mocks.popup).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.popup.mock.calls[0])).toContain(`network=${network}`);
  });
});

describe('a getAddresses request without the name of a network', () => {
  let browser: ReturnType<typeof requestWindow>;
  beforeEach(() => {
    browser = requestWindow();
    vi.stubGlobal('chrome', browser.chrome);
    mocks.popup.mockReset().mockResolvedValue({ id: browser.windowId });
  });
  afterEach(() => vi.unstubAllGlobals());

  test.each([undefined, null, ''])('opens its window on the set network: %j', async network => {
    // As a site sends it: `null` is no name the type of a request knows.
    const params = JSON.parse(JSON.stringify({ network }));
    await getAddressesHandler[1]({ jsonrpc: '2.0', id, method: 'getAddresses', params }, port());
    await new Promise(resolve => setTimeout(resolve));
    expect(browser.answers).toEqual([]);
    expect(mocks.popup).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.popup.mock.calls[0])).not.toContain('network=');
  });
});
