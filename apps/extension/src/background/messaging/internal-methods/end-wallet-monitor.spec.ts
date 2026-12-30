/**
 * @test-kind integration
 * Real:   the service worker's answer to its internal messages, the removal, the address monitor
 * Faked:  chrome.storage and the lock manager, the WebSocket, the price, the clock
 * Proves: the monitor ends with its wallet, whether that wallet is unlocked or locked
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { freshLimits } from '@tests/unit/fresh-limits';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { walletIdOf } from '@shared/storage/wallet-of-window';

vi.mock('@leather.io/services', () => ({
  fetchOrdpoolPrices: () => Promise.reject(new Error('no price')),
}));

/** A WebSocket the spec closes and answers by hand; it never touches a network. */
class FakeWebSocket {
  static readonly OPEN = 1;
  static all: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.all.push(this);
  }
  send() {
    return undefined;
  }
  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function openSockets() {
  return FakeWebSocket.all.filter(socket => socket.readyState === FakeWebSocket.OPEN).length;
}

const watched = {
  chain: 'bitcoin',
  accountIndex: 0,
  isCurrent: true,
  address: 'bc1qa',
  bitcoinUrl: 'https://api.ordpool.space/api',
};
const received = {
  'multi-address-transactions': {
    bc1qa: {
      confirmed: [
        { vin: [], vout: [{ scriptpubkey_address: 'bc1qa', value: 150_000 }], status: {} },
      ],
    },
  },
};
const unlocked = { encryptionKey: 'key', walletUnlocked: true, walletUnlockId: 'unlock' };

let browser: ReturnType<typeof browserStorage>;
const notify = vi.fn();

beforeEach(() => {
  FakeWebSocket.all = [];
  notify.mockClear();
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The service worker as it starts: the monitor goes on with the stored addresses. */
async function startWorker(session: Record<string, unknown>) {
  const local = {
    'persist:root': storedRoot(),
    addressMonitorStore: [watched],
  };
  browser = browserStorage({ local, session });
  vi.stubGlobal('chrome', {
    storage: browser.chromeStorage,
    tabs: { onRemoved: { addListener: () => undefined } },
    runtime: { getURL: (path: string) => `chrome-extension://us/${path}` },
    notifications: { create: notify },
  });
  vi.resetModules();
  const { internalBackgroundMessageHandler } = await import('./message-handler');
  const { initAddressMonitor } = await import('@background/monitors/address-monitor');
  await initAddressMonitor();
  return (method: string) =>
    new Promise(resolve => {
      const message = { method, payload: { walletId: walletIdOf(storedRoot()) } };
      const sender = { url: 'chrome-extension://us/index.html' };
      void internalBackgroundMessageHandler(message as never, sender, resolve);
    });
}

test.each([
  ['RemoveWallet', 'locked', {}],
  ['RemoveWallet', 'unlocked', unlocked],
  ['EndWalletUse', 'locked', {}],
  ['EndWalletUse', 'unlocked', unlocked],
])('%s ends the monitor of a wallet that is %s', async (method, _, session) => {
  const send = await startWorker(session);
  const [socket] = FakeWebSocket.all;
  socket?.onmessage?.({ data: JSON.stringify(received) });
  await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
  expect(openSockets()).toBe(1);

  expect(await send(method)).toEqual({ result: 'done' });
  expect(openSockets()).toBe(0);
  socket?.onmessage?.({ data: JSON.stringify(received) });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(FakeWebSocket.all).toHaveLength(1);
  expect(notify).toHaveBeenCalledTimes(1);
});

test('a monitor of a locked wallet that waits to connect again does not', async () => {
  const send = await startWorker({});
  FakeWebSocket.all[0]?.close(1013);
  expect(await send('RemoveWallet')).toEqual({ result: 'done' });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(FakeWebSocket.all).toHaveLength(1);
  expect(browser.local.all()).toEqual(freshLimits);
});
