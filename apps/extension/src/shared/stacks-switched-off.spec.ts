import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type StacksSwitchOffScope,
  StacksSwitchedOffError,
  installStacksSwitchOff,
  stacksRefusalsKey,
  stacksSwitchedOffLogPrefix,
} from './stacks-switched-off';

/**
 * The backstop of the Stacks switch-off: whatever client builds a request to
 * Hiro, BNS v2, Gamma, ALEX or Sanity, it is refused before it is sent. Each scope
 * here is a fresh object, so the native `fetch` / `open` it wraps is a mock
 * that records whether a request left.
 *
 * The Stacks URLs are requests the upstream Leather code builds for a mainnet
 * account; the others are hosts the wallet keeps using.
 */

const STACKS_URLS = [
  'https://api.hiro.so/extended/v2/addresses/SPS8CKF63P16J28AYF7PXW9E5AACH0NZNTEFWSFE/balances/stx',
  'https://api.hiro.so/v2/contracts/call-read/SP2QEZ06AGJ3RKJPBV14SY1V5BBFNAW33D96YPGZF/BNS-V2/get-primary?tip=latest',
  'https://api.testnet.hiro.so/extended/v1/tx/mempool',
  'https://api.bnsv2.com/names/address/SPS8CKF63P16J28AYF7PXW9E5AACH0NZNTEFWSFE/valid',
  'https://gamma.io/api/get-stacks-nft?id=SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.ALEX-voucher_2599',
  'https://70cnou7r.apicdn.sanity.io/v2024-01-01/data/query/production',
  'https://alex-sdk-api.alexlab.co/',
  'https://api.alexgo.io/v2/public/token-prices',
  // The same hosts with the dot of the root at the end.
  'https://hiro.so./',
  'https://bnsv2.com./',
  'https://gamma.io./',
  'https://sanity.io./',
  'https://api.leather.io./',
  'https://alexlab.co./',
  'https://alexgo.io./',
];

const BITCOIN_URLS = [
  'https://api.ordpool.space/api/v1/prices',
  'https://ord.cat21.space/address/bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq',
  // Token icons are image loads in the wallet, which this guard does not judge.
  'https://images.leather.io/tokens/sbtc.svg',
  // Suffix match on a label boundary only: these merely end in the same letters.
  'https://notgamma.io/x',
  'https://hiro.so.example.org/x',
  'https://api.ordpool.space./x',
];

class FakeXhr {
  static opened: string[] = [];
  open(_method: string, url: string | URL) {
    FakeXhr.opened.push(String(url));
  }
}

function makeScope() {
  FakeXhr.opened = [];
  const nativeFetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(new Response('ok'))
  );
  const scope = {
    fetch: nativeFetch,
    XMLHttpRequest: class extends FakeXhr {},
    location: { href: 'chrome-extension://abc/index.html' },
  } satisfies StacksSwitchOffScope;
  installStacksSwitchOff(scope);
  return { scope, nativeFetch };
}

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  consoleError.mockRestore();
});

describe('installStacksSwitchOff: fetch', () => {
  it.each(STACKS_URLS)('refuses %s without sending it and logs the refusal', async url => {
    const { scope, nativeFetch } = makeScope();
    const parsed = new URL(url);
    await expect(scope.fetch(url)).rejects.toEqual(
      new StacksSwitchedOffError(`${parsed.origin}${parsed.pathname}`)
    );
    expect(nativeFetch).toHaveBeenCalledTimes(0);
    expect(consoleError).toHaveBeenCalledWith(
      `${stacksSwitchedOffLogPrefix} ${parsed.origin}${parsed.pathname}`
    );
  });

  it('refuses a Request object and a URL object', async () => {
    const { scope, nativeFetch } = makeScope();
    await expect(scope.fetch(new Request(STACKS_URLS[0]))).rejects.toBeInstanceOf(
      StacksSwitchedOffError
    );
    await expect(scope.fetch(new URL(STACKS_URLS[3]))).rejects.toBeInstanceOf(
      StacksSwitchedOffError
    );
    expect(nativeFetch).toHaveBeenCalledTimes(0);
  });

  it.each(BITCOIN_URLS)('passes %s through to the native fetch unchanged', async url => {
    const { scope, nativeFetch } = makeScope();
    const init = { method: 'GET' };
    const response = await scope.fetch(url, init);
    expect(await response.text()).toBe('ok');
    expect(nativeFetch).toHaveBeenCalledTimes(1);
    expect(nativeFetch).toHaveBeenCalledWith(url, init);
  });

  it('records each refusal on the scope, where the e2e fixture reads it', async () => {
    const { scope } = makeScope();
    await expect(scope.fetch(STACKS_URLS[0])).rejects.toBeInstanceOf(StacksSwitchedOffError);
    expect(() => new scope.XMLHttpRequest().open('GET', STACKS_URLS[3])).toThrow(
      StacksSwitchedOffError
    );
    const first = new URL(STACKS_URLS[0]);
    const second = new URL(STACKS_URLS[3]);
    expect(Reflect.get(scope, stacksRefusalsKey)).toEqual([
      `${stacksSwitchedOffLogPrefix} ${first.origin}${first.pathname}`,
      `${stacksSwitchedOffLogPrefix} ${second.origin}${second.pathname}`,
    ]);
  });

  it('passes a relative extension URL through', async () => {
    const { scope, nativeFetch } = makeScope();
    await scope.fetch('/assets/logo.svg');
    expect(nativeFetch).toHaveBeenCalledWith('/assets/logo.svg', undefined);
  });

  it('installs once per scope, so a second call does not wrap twice', async () => {
    const { scope, nativeFetch } = makeScope();
    const wrapped = scope.fetch;
    installStacksSwitchOff(scope);
    expect(scope.fetch).toBe(wrapped);
    await scope.fetch(BITCOIN_URLS[0]);
    expect(nativeFetch).toHaveBeenCalledTimes(1);
  });
});

describe('installStacksSwitchOff: XMLHttpRequest (axios in the popup)', () => {
  it.each(STACKS_URLS)('open() throws for %s and nothing is opened', url => {
    const { scope } = makeScope();
    const request = new scope.XMLHttpRequest();
    expect(() => request.open('GET', url)).toThrow(StacksSwitchedOffError);
    expect(FakeXhr.opened).toEqual([]);
  });

  it.each(BITCOIN_URLS)('open() passes %s through', url => {
    const { scope } = makeScope();
    new scope.XMLHttpRequest().open('GET', url);
    expect(FakeXhr.opened).toEqual([url]);
  });

  it('a scope without XMLHttpRequest (the service worker) still guards fetch', async () => {
    const nativeFetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
      Promise.resolve(new Response('ok'))
    );
    const scope: StacksSwitchOffScope = { fetch: nativeFetch };
    installStacksSwitchOff(scope);
    await expect(scope.fetch(STACKS_URLS[0])).rejects.toBeInstanceOf(StacksSwitchedOffError);
    expect(nativeFetch).toHaveBeenCalledTimes(0);
  });
});

/* Requests the upstream Leather code builds for the account's coins and
   history, which carry the account descriptor, and one of its Stacks reads. */
const LEATHER_API_URLS = [
  'https://api.leather.io/v1/utxos/wpkh(xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8)?network=mainnet',
  'https://staging.api.leather.io/v1/transactions/bitcoin/descriptors/tr(xpub6C4MQD2bVDTfdnVe5AYKB6gE7BE4yQeKBRgukQ4Hi3phDB5fCYKEAdViQ2n7kZQ1t728QV4wKGgiR5qGigjNNrm5DCGWYUZDRVNWYb8ZWGK)?network=mainnet&page=1&pageSize=150',
  'https://api.leather.io/v1/app-config',
];

describe('Leather’s API is switched off', () => {
  it.each(LEATHER_API_URLS)('fetch refuses %s without sending it', async url => {
    const { scope, nativeFetch } = makeScope();
    const parsed = new URL(url);
    await expect(scope.fetch(url)).rejects.toEqual(
      new StacksSwitchedOffError(`${parsed.origin}${parsed.pathname}`)
    );
    expect(nativeFetch).toHaveBeenCalledTimes(0);
  });

  it.each(LEATHER_API_URLS)('XHR open() throws for %s and nothing is opened', url => {
    const { scope } = makeScope();
    expect(() => new scope.XMLHttpRequest().open('GET', url)).toThrow(StacksSwitchedOffError);
    expect(FakeXhr.opened).toEqual([]);
  });

  it('a refusal logs the origin and path only, never the query', async () => {
    const { scope } = makeScope();
    await expect(scope.fetch(LEATHER_API_URLS[1])).rejects.toBeInstanceOf(StacksSwitchedOffError);
    expect(String(Reflect.get(scope, stacksRefusalsKey))).not.toContain('pageSize');
  });
});
