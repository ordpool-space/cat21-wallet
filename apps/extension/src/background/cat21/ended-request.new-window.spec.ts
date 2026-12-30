/**
 * @test-kind integration
 * Real:   popup-bridge.ts, goes-with-wallet.ts, wallet-of-window.ts
 * Faked:  the browser's storage and lock manager
 * Proves: a request that ended stays known as unsent when a window starts, for its own wallet only
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { beforeEach, expect, it, vi } from 'vitest';

import { AGENT_REQUEST_MS } from '@shared/cat21/agent-request-end';
import { removeLeftOver } from '@shared/storage/goes-with-wallet';

import { endOverdueCat21Request, endUnsentCat21Request, stashCat21Request } from './popup-bridge';

const ROOT = 'persist:root';

beforeEach(() => {
  vi.stubGlobal('navigator', { locks: lockManager() });
  return () => vi.unstubAllGlobals();
});

/** A request of an agent whose time was up, so that it ended. */
async function endedRequest() {
  const browser = browserStorage({ local: { [ROOT]: storedRoot() }, session: {} });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  const { session: storage } = browser.chromeStorage;
  const { requestId } = await stashCat21Request({
    intent: { recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', feeRate: 7 },
    transport: 'mcp-nmh',
    storage,
    now: () => Date.now() - AGENT_REQUEST_MS,
  });
  expect(await endOverdueCat21Request(storage, requestId)).toBe(true);
  return { browser, storage, requestId };
}

it('a window that starts still finds that nothing was sent', async () => {
  const { storage, requestId } = await endedRequest();
  await removeLeftOver();
  expect(await endOverdueCat21Request(storage, requestId)).toBe(true);
  expect(await endUnsentCat21Request(storage, requestId)).toEqual({ state: 'unsent' });
});

it('nothing of it stays once another wallet is stored', async () => {
  const { browser } = await endedRequest();
  await browser.local.put({ [ROOT]: storedRoot({ wallet: 'two' }) });
  await removeLeftOver();
  expect(browser.session.all()).toEqual({});
});
