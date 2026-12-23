import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type BitcoinNetwork, serverFor } from '@leather.io/models';

/**
 * The guard around every query of the wallet: whatever client builds a request
 * to a server outside the table (`walletServers`), it is refused before it is
 * sent. Each scope here is a fresh object, so the native functions it wraps are
 * mocks that record whether a request left. The module holds the network of the
 * page, so each test loads its own copy.
 */
async function loadGuard() {
  vi.resetModules();
  return import('./server-guard');
}

/** Servers outside the table, and addresses that only look like one in it. */
const otherUrls = [
  'https://example.org/x',
  'https://api.example.org/v2/addresses/bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq/balances',
  'https://a.b.c.example.org/data/query/production',
  'https://node.example.org/api/names?id=bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq',
  'https://api.ordpool.space.example.org/api/x',
  'https://notordpool.space/api/x',
  'https://ordpool.space.example.org/x',
  'http://api.ordpool.space/api/x',
  'https://api.ordpool.space:8443/api/x',
  'https://node.example.org/transactions/descriptors/tr(xpub6C4MQD2)?network=mainnet&page=1&pageSize=150',
  // The dot of the root at the end makes another host name.
  'https://api.ordpool.space./x',
  'blob:https://node.example.org/1',
];

const listedUrls = [
  'https://api.ordpool.space/api/v1/prices',
  'https://api.ordpool.space/api/address/bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq/txs',
  'https://ord.cat21.space/address/bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq',
  'https://mempool.space/testnet4/api/address/tb1q/txs',
  'http://localhost:3010/address/bcrt1q/utxo',
];

class FakeXhr extends EventTarget {
  static opened: string[] = [];
  static aborted = 0;
  readyState = 0;
  responseURL = '';
  open(_method: string, url: string | URL) {
    FakeXhr.opened.push(String(url));
  }
  abort() {
    FakeXhr.aborted += 1;
  }
  /** The browser has the head of an answer, which came from `from`. */
  answer(from: string) {
    this.readyState = 2;
    this.responseURL = from;
    this.dispatchEvent(new Event('readystatechange'));
  }
}

const connected: string[] = [];
class FakeWebSocket {
  static OPEN = 1;
  constructor(url: string | URL) {
    connected.push(`socket ${String(url)}`);
  }
}
class FakeEventSource {
  constructor(url: string | URL) {
    connected.push(`events ${String(url)}`);
  }
}

async function makeScope() {
  FakeXhr.opened = [];
  FakeXhr.aborted = 0;
  connected.length = 0;
  const guard = await loadGuard();
  const nativeFetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(new Response('ok'))
  );
  const sendBeacon = vi.fn(() => true);
  const scope = {
    fetch: nativeFetch,
    XMLHttpRequest: class extends FakeXhr {},
    WebSocket: FakeWebSocket,
    EventSource: FakeEventSource,
    navigator: { sendBeacon },
    location: { href: 'chrome-extension://abc/index.html' },
  };
  Reflect.apply(guard.installServerGuard, undefined, [scope]);
  return { ...guard, scope, nativeFetch, sendBeacon };
}

/** The address as a refusal names it: without the query, which can carry an address. */
function named(url: string) {
  return new URL(url).href.replace(/\?.*$/u, '');
}

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  consoleError.mockRestore();
});

describe('fetch', () => {
  it.each(otherUrls)('refuses %s without sending it and logs the refusal', async url => {
    const { scope, nativeFetch, ServerRefusedError, serverRefusedLogPrefix } = await makeScope();
    await expect(scope.fetch(url)).rejects.toEqual(new ServerRefusedError(named(url)));
    expect(nativeFetch).toHaveBeenCalledTimes(0);
    expect(consoleError).toHaveBeenCalledWith(`${serverRefusedLogPrefix} ${named(url)}`);
  });

  it('refuses a Request object and a URL object', async () => {
    const { scope, nativeFetch, ServerRefusedError } = await makeScope();
    await expect(scope.fetch(new Request(otherUrls[0]))).rejects.toBeInstanceOf(ServerRefusedError);
    await expect(scope.fetch(new URL(otherUrls[3]))).rejects.toBeInstanceOf(ServerRefusedError);
    expect(nativeFetch).toHaveBeenCalledTimes(0);
  });

  it.each(listedUrls)('sends %s, and takes no answer from another place', async url => {
    const { scope, nativeFetch } = await makeScope();
    const response = await scope.fetch(url, { method: 'GET' });
    expect(await response.text()).toBe('ok');
    expect(nativeFetch.mock.calls).toEqual([[url, { method: 'GET', redirect: 'error' }]]);
  });

  it.each(['/assets/logo.svg', 'chrome-extension://abc/argon2.wasm', 'data:text/plain,x'])(
    'reads %s of the extension',
    async url => {
      const { scope, nativeFetch } = await makeScope();
      await scope.fetch(url);
      expect(nativeFetch).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps each refusal on the scope, where the browser tests read it', async () => {
    const { scope, serverRefusalsKey, serverRefusedLogPrefix } = await makeScope();
    await expect(scope.fetch(otherUrls[9])).rejects.toThrow();
    expect(() => new scope.XMLHttpRequest().open('GET', otherUrls[3])).toThrow();
    expect(Reflect.get(scope, serverRefusalsKey)).toEqual([
      `${serverRefusedLogPrefix} ${named(otherUrls[9])}`,
      `${serverRefusedLogPrefix} ${named(otherUrls[3])}`,
    ]);
    expect(String(Reflect.get(scope, serverRefusalsKey))).not.toContain('pageSize');
  });

  it('is guarded once per scope', async () => {
    const { scope, nativeFetch, installServerGuard } = await makeScope();
    const guarded = scope.fetch;
    Reflect.apply(installServerGuard, undefined, [scope]);
    expect(scope.fetch).toBe(guarded);
    await scope.fetch(listedUrls[0]);
    expect(nativeFetch).toHaveBeenCalledTimes(1);
  });

  it('is guarded in a scope that has nothing else', async () => {
    const { installServerGuard, ServerRefusedError } = await loadGuard();
    const nativeFetch = vi.fn(() => Promise.resolve(new Response('ok')));
    const scope = { fetch: nativeFetch };
    installServerGuard(scope);
    await expect(Reflect.apply(scope.fetch, scope, [otherUrls[0]])).rejects.toBeInstanceOf(
      ServerRefusedError
    );
    expect(nativeFetch).toHaveBeenCalledTimes(0);
  });
});

describe('XMLHttpRequest, which axios uses in a page', () => {
  it.each(otherUrls)('open() throws for %s and nothing is opened', async url => {
    const { scope, ServerRefusedError } = await makeScope();
    expect(() => new scope.XMLHttpRequest().open('GET', url)).toThrow(ServerRefusedError);
    expect(FakeXhr.opened).toEqual([]);
  });

  it.each(listedUrls)('open() passes %s through', async url => {
    const { scope } = await makeScope();
    new scope.XMLHttpRequest().open('GET', url);
    expect(FakeXhr.opened).toEqual([url]);
  });

  it('drops an answer that came from another server, and keeps one from the table', async () => {
    const { scope } = await makeScope();
    const request = new scope.XMLHttpRequest();
    request.open('GET', listedUrls[1]);
    request.answer(listedUrls[1]);
    expect(FakeXhr.aborted).toBe(0);
    request.answer('https://example.org/x');
    expect(FakeXhr.aborted).toBe(1);
  });
});

describe('the other ways to reach a server', () => {
  it('a WebSocket opens to the table only', async () => {
    const { scope, ServerRefusedError } = await makeScope();
    expect(() => new scope.WebSocket('wss://example.org/ws')).toThrow(ServerRefusedError);
    expect(() => new scope.WebSocket('wss://mempool.space/api/v1/ws')).toThrow(ServerRefusedError);
    expect(connected).toEqual([]);
    expect(new scope.WebSocket('wss://api.ordpool.space/api/v1/ws')).toBeInstanceOf(FakeWebSocket);
    expect(connected).toEqual(['socket wss://api.ordpool.space/api/v1/ws']);
    expect(scope.WebSocket.OPEN).toBe(1);
  });

  it('an EventSource opens to the table only', async () => {
    const { scope, ServerRefusedError } = await makeScope();
    expect(() => new scope.EventSource('https://example.org/x')).toThrow(ServerRefusedError);
    expect(connected).toEqual([]);
    new scope.EventSource(listedUrls[1]);
    expect(connected).toEqual([`events ${listedUrls[1]}`]);
  });

  it('a beacon goes to the table only', async () => {
    const { scope, sendBeacon, ServerRefusedError } = await makeScope();
    expect(() => Reflect.apply(scope.navigator.sendBeacon, null, [otherUrls[0]])).toThrow(
      ServerRefusedError
    );
    expect(sendBeacon).toHaveBeenCalledTimes(0);
    Reflect.apply(scope.navigator.sendBeacon, null, [listedUrls[1], 'x']);
    expect(sendBeacon).toHaveBeenCalledWith(listedUrls[1], 'x');
  });
});

describe('a page that is on one network', () => {
  function on(bitcoinNetwork: BitcoinNetwork) {
    return { bitcoinNetwork, bitcoinUrl: serverFor('bitcoin-api', bitcoinNetwork) ?? '' };
  }

  it('asks the servers of that network only, and those of the next one after a change', async () => {
    const { scope, askServersOf, ServerRefusedError } = await makeScope();
    const mainnetUrl = listedUrls[1];
    const testnetUrl = listedUrls[3];
    let network = on('testnet4');
    askServersOf(() => network);

    await expect(scope.fetch(mainnetUrl)).rejects.toBeInstanceOf(ServerRefusedError);
    expect(await (await scope.fetch(testnetUrl)).text()).toBe('ok');

    network = on('mainnet');
    await expect(scope.fetch(testnetUrl)).rejects.toBeInstanceOf(ServerRefusedError);
    expect(await (await scope.fetch(mainnetUrl)).text()).toBe('ok');
  });

  it('compares an answer with the network its request was opened on', async () => {
    const { scope, askServersOf } = await makeScope();
    let network = on('mainnet');
    askServersOf(() => network);
    const request = new scope.XMLHttpRequest();
    request.open('POST', listedUrls[1]);
    network = on('testnet4');
    request.answer(listedUrls[1]);
    expect(FakeXhr.aborted).toBe(0);
    // An answer from the network the page is on now is not this request's.
    request.answer(listedUrls[3]);
    expect(FakeXhr.aborted).toBe(1);

    // The same object opened again belongs to the network of that moment.
    request.open('GET', listedUrls[3]);
    request.answer(listedUrls[3]);
    expect(FakeXhr.aborted).toBe(1);
  });

  it('asks the server on this computer that the person entered, and no other one there', async () => {
    const { scope, askServersOf, ServerRefusedError } = await makeScope();
    askServersOf(() => ({ bitcoinNetwork: 'signet', bitcoinUrl: 'http://127.0.0.1:3999/api' }));
    expect(await (await scope.fetch('http://127.0.0.1:3999/api/tx/x')).text()).toBe('ok');
    await expect(scope.fetch('http://127.0.0.1:4000/api/tx/x')).rejects.toBeInstanceOf(
      ServerRefusedError
    );
  });
});
