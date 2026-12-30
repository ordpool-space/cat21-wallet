/**
 * @test-kind integration
 * Real:   the dispatcher of the requests with every handler, the messages of a window to the
 *         service worker, the list, its writer and its lock, the removal of a wallet
 * Faked:  chrome.storage, chrome.tabs and the window that would open, the analytics
 * Proves: which site is connected, and that every other one hears code 16 with no window
 */
import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcErrorCode, endpoints } from '@leather.io/rpc';

import { CONNECTED_SITES_KEY } from '@shared/connected-sites';
import { InternalMethods } from '@shared/message-types';
import { walletIdOf } from '@shared/storage/wallet-of-window';

const mocks = vi.hoisted(() => {
  const event = { addListener: () => undefined };
  vi.stubGlobal('chrome', { tabs: { onRemoved: event }, windows: { onRemoved: event } });
  return { popup: vi.fn(), answer: vi.fn() };
});
vi.mock('@background/popup', () => ({ popup: mocks.popup }));
vi.mock('./rpc-helpers', () => ({
  trackRpcRequestError: vi.fn(),
  trackRpcRequestSuccess: vi.fn(),
}));

// The handlers import the dispatcher that imports every handler. They get this one function of
// it, and the test asks the real dispatcher.
vi.mock('./rpc-message-handler', () => ({
  defineRpcRequestHandler: <M, H>(method: M, handler: H) => [method, handler] as const,
}));

// A module of its own for the runner, so the mock above does not stand in for it.
const dispatcher = './rpc-message-handler?real';
const { rpcMessageHandler }: typeof import('./rpc-message-handler') = await import(dispatcher);
const { internalBackgroundMessageHandler } = await import('./internal-methods/message-handler');

const site = 'https://site.example';
const root = storedRoot();
const own = walletIdOf(root);
const notConnected = {
  code: RpcErrorCode.UNAUTHENTICATED,
  message: 'This site is not connected. Call getAddresses first.',
};

/** Every method the wallet answers: what a site may send with it, and whether it has to connect. */
const methods: Record<string, { needsConnection: boolean; params?: object }> = {
  getAddresses: { needsConnection: false },
  getInfo: { needsConnection: false },
  supportedMethods: { needsConnection: false },
  open: { needsConnection: true, params: { mode: 'popup' } },
  signMessage: { needsConnection: true, params: { message: 'Hello', paymentType: 'p2wpkh' } },
  signPsbt: {
    needsConnection: true,
    params: { hex: bytesToHex(new btc.Transaction().toPSBT()) },
  },
  sendTransfer: {
    needsConnection: true,
    params: {
      recipients: [{ address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', amount: '1000' }],
      network: 'mainnet',
    },
  },
};
const needing = Object.keys(methods).filter(method => methods[method].needsConnection);

let browser: ReturnType<typeof browserStorage>;
beforeEach(() => {
  browser = browserStorage({ local: { 'persist:root': root } });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  const event = { addListener: vi.fn() };
  vi.stubGlobal('chrome', {
    storage: browser.chromeStorage,
    tabs: { sendMessage: mocks.answer, onRemoved: event },
    windows: { onRemoved: event, getAll: () => Promise.resolve([{ id: 11 }]) },
    runtime: { getManifest: () => ({ version: '1.2.3' }), getURL: (path: string) => `own:${path}` },
  });
  mocks.popup.mockReset().mockResolvedValue({ id: 11 });
  mocks.answer.mockReset().mockResolvedValue(undefined);
});

interface Asked {
  method?: string;
  params?: object;
  sender?: object;
}
/** What a page of the site hears, and the address of the window that opened for it. */
async function ask({ method = 'signMessage', params = methods[method]?.params, sender }: Asked) {
  mocks.popup.mockClear();
  mocks.answer.mockClear();
  const event = { addListener: vi.fn() };
  const port = {
    name: 'test-port',
    sender: {
      documentId: 'DOC-4F2A',
      frameId: 0,
      origin: site,
      url: `${site}/page`,
      tab: { id: 7 },
      ...sender,
    },
    onDisconnect: event,
    onMessage: event,
  };
  await rpcMessageHandler({ jsonrpc: '2.0', id: 'req-1', method, params } as any, port as any);
  const url: string | undefined = mocks.popup.mock.calls[0]?.[0].url;
  return {
    answer: mocks.answer.mock.calls[0]?.[1],
    window: url === undefined ? null : new URLSearchParams(url.split('?')[1]),
  };
}

/** What a page of the wallet, or another one, hears from the service worker. */
async function tell(method: InternalMethods, payload: object, url = 'own:popup.html') {
  const answer = vi.fn();
  await internalBackgroundMessageHandler({ method, payload } as any, { url } as any, answer);
  return answer.mock.calls[0][0];
}
function connect(origin = site, accountIndex = 0, walletId = own) {
  const payload = { walletId, site: { origin, fingerprint: 'aabbccdd', accountIndex } };
  return tell(InternalMethods.ConnectSite, payload);
}
function disconnect(origin = site) {
  return tell(InternalMethods.DisconnectSite, { walletId: own, origin });
}
function list() {
  return browser.local.all()[CONNECTED_SITES_KEY];
}
function entry(origin = site, fingerprint = 'aabbccdd') {
  return { origin, fingerprint, accountIndex: 0, lastConnected: '2026-12-24T10:00:00.000Z' };
}

async function expectNotConnected(asked: Asked = {}, error = notConnected) {
  const { answer, window } = await ask(asked);
  expect(answer).toMatchObject({ id: 'req-1', error });
  expect(window).toBeNull();
}

describe('a request of a site', () => {
  it('has a row for each method the wallet answers', async () => {
    const answered = [];
    for (const { method } of Object.values(endpoints)) {
      const { answer } = await ask({ method });
      if (answer?.error?.code !== RpcErrorCode.METHOD_NOT_FOUND) answered.push(method);
    }
    expect(answered.sort()).toEqual(Object.keys(methods).sort());
  });

  it.each(needing)('%s hears code 16 without a connection, and no window opens', async method => {
    await expectNotConnected({ method });
    await connect('https://other.example');
    await expectNotConnected({ method });
  });

  it.each(needing)('%s opens its window once the site is connected', async method => {
    expect(await connect(site, 2)).toEqual({ result: 'done' });
    const { answer, window } = await ask({ method });
    expect(answer?.error).toBeUndefined();
    expect(window?.get('fingerprint')).toBe('aabbccdd');
    expect(window?.get('accountIndex')).toBe('2');
    expect(window?.get('origin')).toBe(site);
  });

  it('that needs no connection is answered without one', async () => {
    expect((await ask({ method: 'getAddresses' })).window?.get('origin')).toBe(site);
    for (const method of ['getInfo', 'supportedMethods']) {
      expect((await ask({ method })).answer).toMatchObject({ result: expect.anything() });
    }
  });

  it('hears code 16 before anything about its parameters', async () => {
    await expectNotConnected({ params: { message: 7 } });
    await connect();
    expect((await ask({ params: { message: 7 } })).answer.error.code).toBe(
      RpcErrorCode.INVALID_PARAMS
    );
  });

  it('counts for the origin the browser names, whatever the request says', async () => {
    await connect();
    const sender = { origin: 'https://evil.example', url: 'https://evil.example/' };
    await expectNotConnected({ params: { ...methods.signMessage.params, origin: site }, sender });
    // A frame of another site in a page of this one.
    await expectNotConnected({
      sender: { ...sender, frameId: 3, tab: { id: 7, url: `${site}/page` } },
    });
    // Another port and another scheme are another site.
    await expectNotConnected({ sender: { origin: 'https://site.example:8443' } });
    await expectNotConnected({ sender: { origin: 'http://site.example' } });
    // A browser that names no origin still names the address.
    const { window } = await ask({ sender: { origin: undefined } });
    expect(window?.get('origin')).toBe(site);
  });

  it.each([...needing, 'getAddresses'])(
    'from a page that has no site opens no window: %s',
    async method => {
      const error = { ...notConnected, message: 'This page cannot be connected.' };
      await browser.local.put({ [CONNECTED_SITES_KEY]: [entry(), entry('null')] });
      // A frame in a sandbox: its address is one of the site, its origin is not.
      await expectNotConnected({ method, sender: { origin: 'null', frameId: 3 } }, error);
      await expectNotConnected({ method, sender: { origin: undefined, url: undefined } }, error);
    }
  );

  it.each([
    ['is no list', 'corrupt'],
    ['has an entry of another shape', [entry(), { origin: site }]],
    ['is an older list', { [site]: entry() }],
  ])('is not connected while what is stored %s, and can connect', async (_, stored) => {
    await browser.local.put({ [CONNECTED_SITES_KEY]: stored });
    await expectNotConnected();
    expect(await connect()).toEqual({ result: 'done' });
    expect((await ask({})).window).not.toBeNull();
  });

  it('is not connected while the list cannot be read', async () => {
    await connect();
    const { get } = browser.chromeStorage.local;
    const read = vi
      .spyOn(browser.chromeStorage.local, 'get')
      .mockImplementation(keys =>
        keys === CONNECTED_SITES_KEY ? Promise.reject(new Error('IO error')) : get(keys)
      );
    await expectNotConnected();
    read.mockRestore();
    expect((await ask({})).window).not.toBeNull();
  });

  it('is not connected with an entry of another wallet, nor without a wallet', async () => {
    await browser.local.put({ [CONNECTED_SITES_KEY]: [entry(site, '11223344')] });
    await expectNotConnected();
    await browser.local.put({ [CONNECTED_SITES_KEY]: [entry()] });
    expect((await ask({})).window).not.toBeNull();
    await browser.chromeStorage.local.remove('persist:root');
    await expectNotConnected();
  });
});

describe('the list', () => {
  it('takes a site, its account and the time, once for each site', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00.000Z') });
    await connect(site, 1);
    await connect('http://localhost:4200');
    vi.setSystemTime(new Date('2026-12-25T11:00:00.000Z'));
    await connect();
    vi.useRealTimers();
    expect(list()).toEqual([
      { ...entry(), lastConnected: '2026-12-25T11:00:00.000Z' },
      entry('http://localhost:4200'),
    ]);
  });

  it('changes nothing for another wallet than the stored one', async () => {
    const refused = { result: 'refused', refusal: 'changed' };
    expect(await connect(site, 0, 'another wallet')).toEqual(refused);
    expect(list()).toBeUndefined();
  });

  it.each(['get', 'set'] as const)(
    'stays as it is when its "%s" fails, and the window hears that',
    async step => {
      await connect();
      const before = list();
      browser.local.before.set(step, () => Promise.reject(new Error('IO error')));
      expect(await connect('https://other.example')).toMatchObject({ result: 'refused' });
      expect(await disconnect()).toMatchObject({ result: 'refused' });
      expect(list()).toEqual(before);
    }
  );

  it('loses a site from the next request on, and no other one', async () => {
    await connect();
    await connect('https://other.example');
    expect(await disconnect()).toEqual({ result: 'done' });
    await expectNotConnected();
    const other = { origin: 'https://other.example', url: 'https://other.example/' };
    expect((await ask({ sender: other })).window).not.toBeNull();
  });

  it('goes with the wallet, in the same step', async () => {
    await connect();
    expect(await tell(InternalMethods.RemoveWallet, { walletId: own })).toEqual({ result: 'done' });
    expect(list()).toBeUndefined();
    // The same words again are a new wallet for the sites.
    await browser.local.put({ 'persist:root': root });
    await expectNotConnected();
  });

  it('is written only for the pages of the wallet', async () => {
    const payload = {
      walletId: own,
      site: { origin: site, fingerprint: 'aabbccdd', accountIndex: 0 },
    };
    await tell(InternalMethods.ConnectSite, payload, `${site}/page`);
    expect(list()).toBeUndefined();
    await connect();
    await tell(InternalMethods.DisconnectSite, { walletId: own, origin: site }, `${site}/page`);
    expect(list()).toHaveLength(1);
  });
});
