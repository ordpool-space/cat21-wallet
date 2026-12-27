import { isListedServer } from '@leather.io/models';

/**
 * Stands around the browser's own ways to ask a server (`fetch`,
 * `XMLHttpRequest`, `WebSocket`) in each scope the wallet runs in, so it holds
 * for every client, whoever wrote it. A server that `walletServers`
 * (`@leather.io/models`) does not name is refused before anything is sent.
 *
 * The policy of the extension, generated from the same table, refuses the same
 * servers in the browser itself, and with them what passes this guard: a
 * redirect to a foreign host, a picture, a frame, a beacon. The guard says which
 * caller asked and fails the browser test it happened in.
 *
 * A refusal is an error, never an empty answer. It says
 * `serverRefusedLogPrefix` in the console and is kept in the scope under
 * `serverRefusalsKey`, where the browser tests read it.
 */

/** @knipignore -- read by the e2e fixture and the spec, which knip does not scan. */
export const serverRefusedLogPrefix = "[cat21] not on the wallet's list of servers, refused:";

/** @knipignore -- read by the e2e fixture and the spec, which knip does not scan. */
export const serverRefusalsKey = 'cat21ServerRefusals';

/** What every refusal throws or rejects with. */
export class ServerRefusedError extends Error {
  constructor(url: string) {
    super(`${serverRefusedLogPrefix} ${url}`);
    this.name = 'ServerRefusedError';
  }
}

/** Files of the extension itself and data in the address; asking them sends nothing out. */
const ownProtocols = ['chrome-extension:', 'moz-extension:', 'data:'];

/**
 * The part of a global scope the guard stands around: the popup's `window` or
 * the service worker's `self`.
 * @knipignore -- the spec builds scopes against it; knip does not scan specs.
 */
export interface GuardedScope {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  XMLHttpRequest?: { prototype: { open: XMLHttpRequest['open'] } };
  WebSocket?: typeof WebSocket;
  location?: { href: string };
}

const guardedScopes = new WeakSet<object>();

export function installServerGuard(scope: GuardedScope = globalThis) {
  if (guardedScopes.has(scope)) return;
  guardedScopes.add(scope);
  const base = scope.location?.href;
  const refusals: string[] = [];
  Reflect.set(scope, serverRefusalsKey, refusals);

  /** The refusal of `raw`, or null when the wallet may ask it. */
  function refusalOf(raw: string): ServerRefusedError | null {
    const url = URL.canParse(raw, base) ? new URL(raw, base) : null;
    if (url && (ownProtocols.includes(url.protocol) || isListedServer(url.href))) return null;
    // The query can carry an address of the wallet; the message leaves it out.
    const error = new ServerRefusedError((url?.href ?? raw).replace(/[?#].*$/u, ''));
    refusals.push(error.message);
    // console, not the pino logger: the e2e fixture reads this exact line, and
    // pino's browser output depends on its environment switch.
    // eslint-disable-next-line no-console
    console.error(error.message);
    return error;
  }

  const nativeFetch = scope.fetch.bind(scope);
  scope.fetch = function guardedFetch(input, init) {
    const refused = refusalOf(input instanceof Request ? input.url : String(input));
    if (refused) return Promise.reject(refused);
    // No server of the wallet knows a cookie of the person or the page that asks.
    return nativeFetch(input, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' });
  };

  const xhr = scope.XMLHttpRequest;
  if (xhr) {
    const nativeOpen = xhr.prototype.open;
    // `open` throws before anything is sent; axios's xhr adapter calls it inside
    // its request promise, so the throw arrives as that promise's rejection.
    xhr.prototype.open = function guardedOpen(
      this: unknown,
      // `open` is overloaded (2 or 5 arguments); the URL is the second either way.
      ...args: unknown[]
    ) {
      const refused = refusalOf(String(args[1]));
      if (refused) throw refused;
      Reflect.apply(nativeOpen, this, args);
    };
  }

  const NativeWebSocket = scope.WebSocket;
  if (NativeWebSocket) {
    scope.WebSocket = class GuardedWebSocket extends NativeWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        const refused = refusalOf(String(url));
        if (refused) throw refused;
        super(url, protocols);
      }
    };
  }
}
