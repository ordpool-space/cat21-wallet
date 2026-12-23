import { isListedServer, isServerOfNetwork } from '@leather.io/models';

/**
 * The one function every query of the wallet goes through. It stands around the
 * browser's own ways to ask a server (`fetch`, `XMLHttpRequest`, `WebSocket`,
 * `EventSource`, `sendBeacon`) in the wallet's pages and in the service worker, so
 * it holds there for every client, whoever wrote it. A server that `walletServers`
 * (`@leather.io/models`) does not name is refused before anything is sent.
 *
 * The decryption worker has no guard. It asks no server: it derives a key and
 * reads one file of the extension, `argon2.wasm`.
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

/** The start of every refusal's message; the e2e fixture reads it in the console. */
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

/** The network a request is made on, null where one scope answers for several. */
function networkNow(): AskingNetwork | null {
  return readNetwork ? readNetwork() : null;
}

function mayAsk(url: string, network: AskingNetwork | null): boolean {
  return network ? isServerOfNetwork(url, network) : isListedServer(url);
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

  /** The refusal of `raw`, or null when the wallet may ask it on `network`. */
  function refusalOf(raw: string, network = networkNow()): ServerRefusedError | null {
    if (!URL.canParse(raw, base)) return refusal(raw);
    const url = new URL(raw, base);
    if (ownProtocols.includes(url.protocol) || mayAsk(url.href, network)) return null;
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
    // The network each request was opened on: its answer is compared with that
    // one, whatever network the page is on by then.
    const openedOn = new WeakMap<XMLHttpRequest, AskingNetwork | null>();
    prototype.open = function guardedOpen(
      this: XMLHttpRequest,
      // `open` is overloaded (2 or 5 arguments); the URL is the second either way.
      ...args: unknown[]
    ) {
      // Thrown before anything is sent; axios calls `open` inside its request
      // promise, so the throw arrives as that promise's rejection.
      const network = networkNow();
      const refused = refusalOf(String(args[1]), network);
      if (refused) throw refused;
      const isWatched = openedOn.has(this);
      openedOn.set(this, network);
      if (!isWatched) {
        // XMLHttpRequest follows redirects by itself: an answer from a server
        // outside the table is dropped before anyone reads it.
        this.addEventListener('readystatechange', () => {
          if (this.readyState !== 2 || this.responseURL === '') return;
          if (refusalOf(this.responseURL, openedOn.get(this))) this.abort();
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
