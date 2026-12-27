import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type GuardedScope,
  ServerRefusedError,
  installServerGuard,
  serverRefusalsKey,
  serverRefusedLogPrefix,
} from './server-guard';

/** `stacks-switched-off.spec.ts` asks the same guard for the servers of Stacks and of Leather. */

const refusedUrls = [
  'https://node.example.org/api/address/bc1q',
  // A listed host, on a path or over a protocol the table does not name.
  'https://mempool.space/api/address/bc1q',
  'https://api.ordpool.space/other',
  'http://api.ordpool.space/api/tx',
];

const passedUrls = [
  'https://api.ordpool.space/api/address/bc1q/utxo',
  'https://ord.cat21.space/output/ab:0',
  // Regtest, and a network the person entered.
  'http://localhost:3011/tx',
  'http://127.0.0.1:3999/api/tx',
];

const ownUrls = ['argon2.wasm', 'chrome-extension://abc/assets/logo.svg', 'data:text/plain,x'];

function guardedScope() {
  const opened: string[] = [];
  const sockets: string[] = [];
  const nativeFetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(new Response('ok'))
  );
  class NativeWebSocket extends WebSocket {
    constructor(url: string | URL) {
      // A closed port of this computer; no test asks a real server.
      super('ws://127.0.0.1:1/');
      sockets.push(String(url));
      this.close();
    }
  }
  const scope = {
    fetch: nativeFetch,
    XMLHttpRequest: class {
      open(_method: string, url: string | URL) {
        opened.push(String(url));
      }
    },
    WebSocket: NativeWebSocket,
    location: { href: 'chrome-extension://abc/index.html' },
  } satisfies GuardedScope;
  installServerGuard(scope);
  return { scope, nativeFetch, opened, sockets };
}

function asSocket(url: string) {
  return url.replace(/^http/u, 'ws');
}

const consoleError = vi.spyOn(console, 'error');
beforeEach(() => void consoleError.mockReset().mockImplementation(() => undefined));
afterEach(() => void consoleError.mockReset());

describe('the guard around the ways to ask a server', () => {
  it.each(refusedUrls)('refuses %s, whichever way it is asked', async url => {
    const { scope, nativeFetch, opened, sockets } = guardedScope();
    await expect(scope.fetch(url)).rejects.toBeInstanceOf(ServerRefusedError);
    expect(() => new scope.XMLHttpRequest().open('GET', url)).toThrow(ServerRefusedError);
    expect(() => new scope.WebSocket(asSocket(url))).toThrow(ServerRefusedError);
    expect(nativeFetch).not.toHaveBeenCalled();
    expect([opened, sockets]).toEqual([[], []]);
  });

  it('refuses the socket of a listed server outside its own path', () => {
    const { scope, sockets } = guardedScope();
    expect(() => new scope.WebSocket('wss://mempool.space/api/v1/ws')).toThrow(ServerRefusedError);
    expect(sockets).toEqual([]);
  });

  it.each(passedUrls)('lets %s pass', async url => {
    const { scope, nativeFetch, opened } = guardedScope();
    await scope.fetch(url);
    new scope.XMLHttpRequest().open('GET', url);
    expect(nativeFetch.mock.calls.map(([input]) => input)).toEqual([url]);
    expect(opened).toEqual([url]);
  });

  it.each(['wss://api.ordpool.space/api/v1/ws', 'ws://localhost:3011/v1/ws'])(
    'lets the socket %s pass',
    url => {
      const { scope, sockets } = guardedScope();
      expect(new scope.WebSocket(url)).toBeInstanceOf(WebSocket);
      expect(sockets).toEqual([url]);
    }
  );

  it.each(ownUrls)('lets %s of the extension itself pass', async url => {
    const { scope, nativeFetch, opened } = guardedScope();
    await scope.fetch(url);
    new scope.XMLHttpRequest().open('GET', url);
    expect(nativeFetch).toHaveBeenCalledTimes(1);
    expect(opened).toEqual([url]);
  });

  it('sends no cookies and no referrer with a fetch, also when a caller asks for them', async () => {
    const { scope, nativeFetch } = guardedScope();
    await scope.fetch(passedUrls[0], {
      method: 'POST',
      credentials: 'include',
      referrerPolicy: 'unsafe-url',
    });
    expect(nativeFetch).toHaveBeenCalledWith(passedUrls[0], {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  });

  it('writes each refusal without the query and keeps it where the browser tests read it', async () => {
    const { scope } = guardedScope();
    await expect(scope.fetch(`${refusedUrls[2]}?address=bc1q#x`)).rejects.toThrow(refusedUrls[2]);
    const line = `${serverRefusedLogPrefix} ${refusedUrls[2]}`;
    expect(consoleError.mock.calls).toEqual([[line]]);
    expect(Reflect.get(scope, serverRefusalsKey)).toEqual([line]);
  });
});

it.each(['index.html', 'popup.html', 'action-popup.html'])(
  '%s names no page as the one that asks, also with XMLHttpRequest',
  page => {
    const html = readFileSync(new URL(`../../public/html/${page}`, import.meta.url), 'utf8');
    expect(html).toContain('<meta name="referrer" content="no-referrer" />');
  }
);
