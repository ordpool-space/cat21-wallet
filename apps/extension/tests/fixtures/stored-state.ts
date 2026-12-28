import { type BrowserContext, type Page, expect } from '@playwright/test';

/** What a test changes in the state the wallet stores (`persist:root`); the rest passes as it is. */
interface StoredState {
  chains?: { stx?: Record<string, { highestAccountIndex?: number }> };
  networks?: { ids?: string[]; entities?: Record<string, unknown>; currentNetworkId?: string };
  settings?: Record<string, unknown>;
  [slice: string]: unknown;
}

function extensionOrigin(extensionId: string) {
  return `chrome-extension://${extensionId}/`;
}

/** The service worker of the wallet: it reaches the storage without a page of the wallet. */
function workerOf(context: BrowserContext, extensionId: string) {
  const worker = context
    .serviceWorkers()
    .find(found => found.url().startsWith(extensionOrigin(extensionId)));
  if (!worker) throw new Error('The extension has no service worker');
  return worker;
}

/** What the wallet stores, `undefined` while it stores nothing. */
export async function readStoredState(
  context: BrowserContext,
  extensionId: string
): Promise<StoredState | undefined> {
  const stored = await workerOf(context, extensionId).evaluate(() =>
    chrome.storage.local.get('persist:root')
  );
  return stored['persist:root'];
}

/**
 * Changes the state the wallet stores while no page of the wallet is open, then loads the
 * wallet in `page`. An open page saves its own whole state some ticks after each change of
 * it, so its save could land after this one and undo it.
 */
export async function changeStoredState(
  page: Page,
  extensionId: string,
  change: (stored: StoredState) => StoredState
) {
  await page.goto('about:blank');
  const context = page.context();
  const origin = extensionOrigin(extensionId);
  if (context.pages().some(other => other.url().startsWith(origin))) {
    throw new Error('A page of the wallet is still open and could undo the change of its state');
  }
  const stored = await readStoredState(context, extensionId);
  if (stored === undefined) throw new Error('The wallet has no stored state to change');
  const state = change(stored);
  await workerOf(context, extensionId).evaluate(
    changed => chrome.storage.local.set({ 'persist:root': changed }),
    state
  );
  await page.goto(`${origin}index.html`);
}

/** The networks of the wallet as it runs in `page`, once it took over what is stored. */
export async function runningNetworks(page: Page) {
  await expect
    .poll(() => page.evaluate(() => window.debug.logStore()._persist?.rehydrated === true), {
      message: 'The wallet has to take over its stored state',
      timeout: 30_000,
    })
    .toBe(true);
  return page.evaluate(() => {
    const { currentNetworkId, ids } = window.debug.logStore().networks;
    return { currentNetworkId, ids: ids.map(String) };
  });
}

/** Fails when the wallet in `page` runs on another network than the test put into its state. */
export async function expectRunningOn(page: Page, networkId: string) {
  const { currentNetworkId } = await runningNetworks(page);
  expect(currentNetworkId, 'The wallet has to run on the network the test chose').toBe(networkId);
}
