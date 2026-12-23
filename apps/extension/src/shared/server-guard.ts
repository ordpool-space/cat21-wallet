import { isListedServer, isServerOfNetwork } from '@leather.io/models';

/**
 * The one function every query of the wallet goes through. It stands around the
 * browser's own ways to ask a server (`fetch`, `XMLHttpRequest`, `WebSocket`,
 * `EventSource`, `sendBeacon`) in each scope the wallet runs in, so it holds for
 * every client, whoever wrote it. A server that `walletServers`
 * (`@leather.io/models`) does not name is refused before anything is sent.
 *
 * A page of the wallet is on one network at a time (`askServersOf`), so there
 * the server also has to be one of that network. The service worker answers
 * for several networks at once, the selected one and those of open requests;
 * each of its callers names the server of its network.
 *
 * The policy of the extension, written from the same table, refuses the same
 * servers in the browser itself. This guard is narrower: it compares the
 * network and the query too, and refuses an answer from another place.
 *
 * A refusal is an error, never an empty answer. It says
 * `serverRefusedLogPrefix` in the console and is kept in the scope under
 * `serverRefusalsKey`, where the browser tests read it.
 */

/** @knipignore -- read by the e2e fixture and the spec, which knip does not scan. */
// ts-unused-exports:disable-next-line
export const serverRefusedLogPrefix = "[cat21] not on the wallet's list of servers, refused:";

/** @knipignore -- read by the e2e fixture and the spec, which knip does not scan. */
// ts-unused-exports:disable-next-line
export const serverRefusalsKey = 'cat21ServerRefusals';

/** What every refusal throws or rejects with. */
export class ServerRefusedError extends Error {
  constructor(url: string) {
    super(`${serverRefusedLogPrefix} ${url}`);
    this.name = 'ServerRefusedError';
  }
}

/** Addresses inside the extension or the page itself; asking them sends nothing out. */
const ownProtocols = ['chrome-extension:', 'moz-extension:', 'data:'];

/**
 * The part of a global scope the guard stands around: the popup's `window` or
 * the service worker's `self`.
 * @knipignore -- the spec builds scopes against it; knip does not scan specs.
 */
// ts-unused-exports:disable-next-line
export interface GuardedScope {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  XMLHttpRequest?: { prototype: XMLHttpRequest };
  WebSocket?: typeof WebSocket;
  EventSource?: typeof EventSource;
  navigator?: { sendBeacon?: Navigator['sendBeacon'] };
  location?: { href: string };
}

type AskingNetwork = Parameters<typeof isServerOfNetwork>[1];

const guardedScopes = new WeakSet<object>();
let readNetwork: (() => AskingNetwork) | null = null;

/** Every later request also has to be to a server of the network `read` gives. */
export function askServersOf(read: () => AskingNetwork) {
  readNetwork = read;
}

function mayAsk(url: string): boolean {
  return readNetwork ? isServerOfNetwork(url, readNetwork()) : isListedServer(url);
}

export function installServerGuard(scope: GuardedScope = globalThis) {
  if (guardedScopes.has(scope)) return;
  guardedScopes.add(scope);
  const base = scope.location?.href;
  const refusals: string[] = [];
  Reflect.set(scope, serverRefusalsKey, refusals);

  function refusal(url: string): ServerRefusedError {
    // The query can carry an address; the message leaves it out.
    const error = new ServerRefusedError(url.replace(/[?#].*$/u, ''));
    refusals.push(error.message);
    // console, not the pino logger: the e2e fixture reads this exact line, and
    // pino's browser output depends on its environment switch.
    // eslint-disable-next-line no-console
    console.error(error.message);
    return error;
  }

  /** The refusal of `raw`, or null when the wallet may ask it. */
  function refusalOf(raw: string): ServerRefusedError | null {
    if (!URL.canParse(raw, base)) return refusal(raw);
    const url = new URL(raw, base);
    if (ownProtocols.includes(url.protocol) || mayAsk(url.href)) return null;
    return refusal(url.href);
  }

  const nativeFetch = scope.fetch.bind(scope);
  scope.fetch = function guardedFetch(input, init) {
    const refused = refusalOf(input instanceof Request ? input.url : String(input));
    if (refused) return Promise.reject(refused);
    // An answer from another place than the one asked is refused.
    return nativeFetch(input, { ...init, redirect: 'error' });
  };

  if (scope.XMLHttpRequest) {
    const { prototype } = scope.XMLHttpRequest;
    const nativeOpen = prototype.open;
    const watched = new WeakSet<XMLHttpRequest>();
    prototype.open = function guardedOpen(
      this: XMLHttpRequest,
      // `open` is overloaded (2 or 5 arguments); the URL is the second either way.
      ...args: unknown[]
    ) {
      // Thrown before anything is sent; axios calls `open` inside its request
      // promise, so the throw arrives as that promise's rejection.
      const refused = refusalOf(String(args[1]));
      if (refused) throw refused;
      if (!watched.has(this)) {
        watched.add(this);
        // XMLHttpRequest follows redirects by itself: an answer from a server
        // outside the table is dropped before anyone reads it.
        this.addEventListener('readystatechange', () => {
          if (this.readyState !== 2 || this.responseURL === '') return;
          if (refusalOf(this.responseURL)) this.abort();
        });
      }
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

  const NativeEventSource = scope.EventSource;
  if (NativeEventSource) {
    scope.EventSource = class GuardedEventSource extends NativeEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        const refused = refusalOf(String(url));
        if (refused) throw refused;
        super(url, init);
      }
    };
  }

  const nativeSendBeacon = scope.navigator?.sendBeacon?.bind(scope.navigator);
  if (scope.navigator && nativeSendBeacon) {
    scope.navigator.sendBeacon = function guardedSendBeacon(url, data) {
      const refused = refusalOf(String(url));
      if (refused) throw refused;
      return nativeSendBeacon(url, data);
    };
  }
}
