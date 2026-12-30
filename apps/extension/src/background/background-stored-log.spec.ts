/**
 * @test-kind unit
 * Real:   background.ts as the browser starts it, logger-storage.ts, appended-lists.ts
 * Faked:  the browser's storage and lock manager, its events, the handlers
 *         of website requests and the bridge for agents
 * Proves: the start of the service worker alone removes the stored lines of another form
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./messaging/answer-closed-request', () => ({ answerClosedRequests: () => undefined }));
vi.mock('./messaging/rpc-message-handler', () => ({ rpcMessageHandler: () => undefined }));
vi.mock('./cat21/install-cat21-nmh-agent', () => ({ installCat21NmhAgent: () => undefined }));

const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const time = '2026-12-01T00:00:00.000Z';
const old = [time, 'error', 'It failed', { type: 'Error', msg: `${address} got 51000` }];
const own = [time, 'error', 'It failed', { error: 'AxiosError', status: 503 }];

let browser: ReturnType<typeof browserStorage>;
let isMenuMade: boolean;

/** Starts the service worker beside these stored lines. */
async function start(logs: unknown[], getting?: () => Promise<void>) {
  browser = browserStorage({ local: { logs } });
  if (getting) browser.local.before.set('get', getting);
  isMenuMade = false;
  const event = { addListener: () => undefined };
  vi.stubGlobal('chrome', {
    contextMenus: {
      create: () => (isMenuMade = true),
      removeAll: () => undefined,
      onClicked: event,
    },
    notifications: { onClicked: event },
    runtime: {
      connectNative: () => undefined,
      getURL: (path: string) => `chrome-extension://ext/${path}`,
      onConnect: event,
      onInstalled: event,
      onMessage: event,
    },
    storage: browser.chromeStorage,
    tabs: { onRemoved: event },
    windows: { onRemoved: event },
  });
  vi.resetModules();
  await import('./background');
}

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
});
// The browser stays: the start has steps of its own that come after a test.
afterEach(() => vi.restoreAllMocks());

describe('the start of the service worker', { timeout: 60_000 }, () => {
  it('removes the stored lines of another form, and leaves the others', async () => {
    await start([old, own, 'a damaged line', own]);
    await vi.waitFor(() => expect(browser.local.all().logs).toEqual([own, own]));
    // One write: no line of the log came with it.
    expect(browser.local.writes).toEqual([{ logs: [own, own] }]);
  });

  it('goes on when the stored log cannot be read, and says so on the console', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const error = new Error('No storage');
    await start([old], () => Promise.reject(error));
    await vi.waitFor(() =>
      expect(said).toHaveBeenCalledWith('The lines of the log were not looked through', error)
    );
    expect(isMenuMade).toBe(true);
  });
});
