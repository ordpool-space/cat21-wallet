/**
 * Stacks is switched off in the CAT-21 wallet: the wallet makes no request to
 * Hiro, BNS v2, Gamma, ALEX or Leather's Sanity CMS, and shows no Stacks balance,
 * action or link a user could follow there. Leather's API (`api.leather.io`
 * and its subdomains, such as `staging.api.leather.io`) is switched off the
 * same way: the wallet reads its coins and history from the network's own
 * Esplora API, address by address, and sends no descriptor to anyone.
 *
 * Two layers do this.
 *
 *   - At the source, marked `HACK -- Cat21: Stacks off in cat21-wallet`: no
 *     Stacks address in the account addresses or the activity list, the BNS
 *     name, learn-section and sBTC-deposit queries disabled, the restore
 *     lookup BTC-only, and the Stacks rows, buttons and links of the rendered
 *     screens (home tokens, Swap, Receive, empty collectibles, the error
 *     support link, Leather's promo cards on home, the sBTC and Stacking
 *     guides of the tokens learn section) gated on `stacksSwitchedOff`. So the
 *     screens stay deterministic and no Stacks number is shown.
 *   - The backstop for every other path, including the upstream Stacks code
 *     that stays in the bundle: `installStacksSwitchOff` replaces `fetch` and
 *     `XMLHttpRequest.prototype.open` in one global scope, so a request to a
 *     switched-off host is refused before it is sent, whichever client builds
 *     it (axios on either adapter, `@stacks/*`, the Sanity client). It covers
 *     those two APIs only; an image load or a navigation is not a request it
 *     sees, which is why the rendered links are gated at their source.
 *
 * A refusal is an error, not a silent empty answer: it rejects with
 * `StacksSwitchedOffError`, logs `stacksSwitchedOffLogPrefix` and is recorded
 * on the scope under `stacksRefusalsKey`, which the e2e fixture reads from the
 * service worker at teardown (its console lines before the fixture subscribes
 * are not observable). A caller that reaches the backstop is a caller that
 * still has to be switched off at its source.
 */

/** The central switch the rendered Stacks surfaces are gated on. */
export const stacksSwitchedOff = true;

/** Hosts matched by suffix, so every subdomain is covered (`api.testnet.hiro.so`, `70cnou7r.apicdn.sanity.io`, `staging.api.leather.io`). */
const switchedOffHostSuffixes = [
  'hiro.so',
  'bnsv2.com',
  'gamma.io',
  'sanity.io',
  'api.leather.io',
  'alexlab.co',
  'alexgo.io',
];

/** @knipignore -- read by the e2e fixture and the spec, which knip does not scan. */
export const stacksSwitchedOffLogPrefix = '[cat21] host is switched off, request refused:';

/** @knipignore -- read by the e2e fixture and the spec, which knip does not scan. */
export const stacksRefusalsKey = 'cat21StacksRefusals';

/** What every refusal rejects with. */
export class StacksSwitchedOffError extends Error {
  constructor(readonly url: string) {
    super(`${stacksSwitchedOffLogPrefix} ${url}`);
    this.name = 'StacksSwitchedOffError';
  }
}

function isStacksSwitchedOffHost(hostname: string): boolean {
  // `hiro.so.` is the same host, written with the root of the names.
  const host = hostname.toLowerCase().replace(/\.$/u, '');
  return switchedOffHostSuffixes.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

function parseUrl(raw: string, base: string | undefined): URL | null {
  try {
    return new URL(raw, base);
  } catch {
    // Not a URL this guard can judge; the native call reports it itself.
    return null;
  }
}

/**
 * The part of a global scope the guard replaces: the popup's `window` or the
 * service worker's `self`.
 * @knipignore -- the spec builds fake scopes against it; knip does not scan specs.
 */
export interface StacksSwitchOffScope {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  XMLHttpRequest?: { prototype: { open: XMLHttpRequest['open'] } };
  location?: { href: string };
}

const installedScopes = new WeakSet<object>();

export function installStacksSwitchOff(scope: StacksSwitchOffScope = globalThis) {
  if (installedScopes.has(scope)) return;
  installedScopes.add(scope);
  const base = scope.location?.href;
  const refusals: string[] = [];
  Reflect.set(scope, stacksRefusalsKey, refusals);

  function refusal(url: URL): StacksSwitchedOffError {
    const error = new StacksSwitchedOffError(`${url.origin}${url.pathname}`);
    refusals.push(error.message);
    // console, not the pino logger: the e2e fixture reads this exact line, and
    // pino's browser output depends on its environment switch.
    // eslint-disable-next-line no-console
    console.error(error.message);
    return error;
  }

  const nativeFetch = scope.fetch.bind(scope);
  scope.fetch = function stacksSwitchedOffFetch(input, init) {
    const raw = input instanceof Request ? input.url : String(input);
    const url = parseUrl(raw, base);
    if (url && isStacksSwitchedOffHost(url.hostname)) return Promise.reject(refusal(url));
    return nativeFetch(input, init);
  };

  const xhr = scope.XMLHttpRequest;
  if (!xhr) return;
  const nativeOpen = xhr.prototype.open;
  // `open` throws before anything is sent; axios's xhr adapter calls it inside
  // its request promise, so the throw arrives as that promise's rejection.
  xhr.prototype.open = function stacksSwitchedOffOpen(
    this: unknown,
    // `open` is overloaded (2 or 5 arguments); the URL is the second either way.
    ...args: unknown[]
  ) {
    const url = parseUrl(String(args[1]), base);
    if (url && isStacksSwitchedOffHost(url.hostname)) throw refusal(url);
    Reflect.apply(nativeOpen, this, args);
  };
}
