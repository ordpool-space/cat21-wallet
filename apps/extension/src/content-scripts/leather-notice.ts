/**
 * A notice across the top of a page that talks to real Leather while the
 * CAT-21 wallet is installed too.
 *
 * Both wallets speak Leather's interface. With both installed, the page's
 * `window.LeatherProvider` is Leather's and Leather answers (the CAT-21 wallet
 * gives way, `packages/provider/src/index.ts`), so a person who wanted the
 * CAT-21 wallet sees Leather open instead. The notice says why and how to
 * change it.
 *
 * Detection needs no access to the page's scripts: the CAT-21 wallet's own
 * inpage script fires `cat21Wallet…` events (`@shared/inpage-types`), so a
 * DOM event with one of Leather's names comes from Leather's inpage script,
 * which means Leather is installed and the page is asking it.
 *
 * Chrome offers extensions no API for its own infobar, so the notice is an
 * overlay in a shadow root: page CSS cannot restyle it, and it does not move
 * the page's layout. It shows in the top frame only, so a dapp inside an
 * iframe that asks Leather goes without it.
 */

/**
 * The DOM events Leather's inpage script fires: `request` for its provider
 * (leather-io/mono `src/shared/inpage-types.ts`), the `hiroWallet…` ones for
 * the legacy methods of older Leather releases.
 */
const LEATHER_DOM_EVENTS = [
  'request',
  'hiroWalletStacksAuthenticationRequest',
  'hiroWalletSignatureRequest',
  'hiroWalletStructuredDataSignatureRequest',
  'hiroWalletStacksTransactionRequest',
  'hiroWalletPsbtRequest',
] as const;

/**
 * What the notice says about the two wallets' interfaces: the CAT-21 wallet
 * answers Leather's Bitcoin methods, none of its Stacks ones.
 */
const INTERFACE_SENTENCE =
  "CAT-21 wallet speaks Leather's Bitcoin interface, so it works with Bitcoin sites built for Leather.";

const LEATHER_NOTICE_TEXT = `CAT-21 wallet: This site is connecting to Leather. ${INTERFACE_SENTENCE} Both wallets are active right now, so CAT-21 wallet gives way to Leather. To use CAT-21 wallet here instead, turn off Leather in your browser's extension settings.`;

/** Set once the person chose "Don't show again". */
const LEATHER_NOTICE_HIDDEN_KEY = 'cat21LeatherNoticeHidden';

/** The part of `chrome.storage.local` the notice uses. */
interface NoticeStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

const STYLE = `
:host { all: initial; }
.bar {
  position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647;
  display: flex; align-items: center; gap: 12px;
  box-sizing: border-box; padding: 8px 12px;
  background: #fff4c2; color: #1f1f1f;
  border-bottom: 1px solid #e3cf79;
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15);
}
.text { flex: 1; }
button {
  font: inherit; color: inherit; cursor: pointer;
  background: transparent; border: 1px solid #c9b45c; border-radius: 4px;
  padding: 2px 8px;
}
button.close { border: none; font-size: 16px; line-height: 1; padding: 2px 6px; }
@media (max-width: 500px) { .bar { flex-wrap: wrap; gap: 6px; font-size: 12px; } }
@media print { .bar { display: none; } }
`;

function renderNotice(doc: Document, onHideForGood: () => Promise<void>): HTMLElement {
  const host = doc.createElement('div');
  host.setAttribute('data-cat21-leather-notice', '');
  const root = host.attachShadow({ mode: 'open' });

  const style = doc.createElement('style');
  style.textContent = STYLE;

  const bar = doc.createElement('div');
  bar.className = 'bar';
  bar.setAttribute('role', 'status');

  const text = doc.createElement('span');
  text.className = 'text';
  text.textContent = LEATHER_NOTICE_TEXT;

  const hide = doc.createElement('button');
  hide.type = 'button';
  hide.textContent = "Don't show again";
  hide.addEventListener('click', () => {
    void onHideForGood().finally(() => host.remove());
  });

  const close = doc.createElement('button');
  close.type = 'button';
  close.className = 'close';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => host.remove());

  bar.append(text, hide, close);
  root.append(style, bar);
  doc.documentElement.append(host);
  return host;
}

function isJsonRpcRequest(event: Event): boolean {
  const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
  return (
    typeof detail === 'object' &&
    detail !== null &&
    Reflect.get(detail, 'jsonrpc') === '2.0' &&
    typeof Reflect.get(detail, 'method') === 'string'
  );
}

/**
 * Shows the notice on the first Leather request of this page, unless the
 * person chose "Don't show again". "×" closes it for this page load. Returns
 * a function that stops listening.
 */
export function installLeatherNotice(doc: Document, storage: NoticeStorage): () => void {
  let handled = false;

  async function onLeatherRequest() {
    if (handled) return;
    handled = true;
    // A failed read cannot say the person hid the notice, so it shows.
    const stored = await storage.get(LEATHER_NOTICE_HIDDEN_KEY).catch(() => ({}));
    if (Reflect.get(stored, LEATHER_NOTICE_HIDDEN_KEY) === true) return;
    renderNotice(doc, () => storage.set({ [LEATHER_NOTICE_HIDDEN_KEY]: true }));
  }

  function listener(event: Event) {
    // Leather's provider request carries a JSON-RPC envelope; a page's own
    // `request` event without one is not Leather.
    if (event.type === 'request' && !isJsonRpcRequest(event)) return;
    void onLeatherRequest();
  }
  for (const name of LEATHER_DOM_EVENTS) doc.addEventListener(name, listener);
  return () => {
    for (const name of LEATHER_DOM_EVENTS) doc.removeEventListener(name, listener);
  };
}
