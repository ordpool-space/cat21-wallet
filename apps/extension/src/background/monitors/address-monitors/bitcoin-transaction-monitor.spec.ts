import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchOrdpoolPrices } from '@leather.io/services';

import { logger } from '@shared/logger';
import { monitorSocketLogKey } from '@shared/monitor-socket-log';

import type { MonitoredAddress } from '../address-monitor';
import { createBitcoinTransactionMonitor } from './bitcoin-transaction-monitor';

vi.mock('@leather.io/services', () => ({ fetchOrdpoolPrices: vi.fn() }));

/** A WebSocket the spec opens, answers and closes by hand; it never touches a network. */
class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static all: FakeWebSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readyState = FakeWebSocket.CONNECTING;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code: 1000, reason: '' });
  }
  serverOpens() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  serverSends(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  serverCloses(code: number) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason: '' });
  }
}

const ORDPOOL_API = 'https://api.ordpool.space/api';

/** Accepts the stored shape as the monitor receives it, without checking its fields. */
function isMonitoredAddressList(value: unknown): value is MonitoredAddress[] {
  return Array.isArray(value);
}

function bitcoin(address: string, bitcoinUrl = ORDPOOL_API): MonitoredAddress {
  return {
    chain: 'bitcoin',
    accountIndex: 0,
    isCurrent: true,
    address,
    bitcoinUrl,
    hasDollarValue: true,
  };
}

beforeEach(() => {
  FakeWebSocket.all = [];
  Reflect.deleteProperty(globalThis, monitorSocketLogKey);
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.spyOn(Math, 'random').mockReturnValue(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createBitcoinTransactionMonitor', () => {
  it('tracks the bitcoin addresses on the active network’s own WebSocket, with a ping the backend answers', () => {
    createBitcoinTransactionMonitor([
      bitcoin('bc1qa'),
      bitcoin('bc1qb'),
      {
        chain: 'stacks',
        accountIndex: 0,
        isCurrent: true,
        address: 'SP1',
        bitcoinUrl: ORDPOOL_API,
        hasDollarValue: true,
      },
    ]);
    expect(FakeWebSocket.all.map(ws => ws.url)).toEqual(['wss://api.ordpool.space/api/v1/ws']);
    const [ws] = FakeWebSocket.all;
    ws?.serverOpens();
    expect(ws?.sent).toEqual([{ 'track-addresses': ['bc1qa', 'bc1qb'] }, { action: 'ping' }]);
    vi.advanceTimersByTime(20_000);
    expect(ws?.sent.at(-1)).toEqual({ action: 'ping' });
  });

  it('opens no socket for addresses without a readable network URL, and says so in an empty list', () => {
    createBitcoinTransactionMonitor([bitcoin('bc1qa', '')]);
    expect(FakeWebSocket.all).toEqual([]);
    expect(Reflect.get(globalThis, monitorSocketLogKey)).toEqual([]);
  });

  it('opens no socket for addresses stored without a network URL, until the popup syncs them', () => {
    // The address store of an older version has no bitcoinUrl; it reaches the
    // monitor as untyped JSON from chrome.storage.
    const stored: unknown = JSON.parse(
      '[{"chain":"bitcoin","accountIndex":0,"isCurrent":true,"address":"bc1qa"}]'
    );
    const monitor = createBitcoinTransactionMonitor(isMonitoredAddressList(stored) ? stored : []);
    expect(FakeWebSocket.all).toEqual([]);
    monitor.syncAddresses([bitcoin('bc1qa')]);
    expect(FakeWebSocket.all.map(ws => ws.url)).toEqual(['wss://api.ordpool.space/api/v1/ws']);
  });

  it('reconnects with a growing delay while the backend does not answer, and starts over once it does', () => {
    createBitcoinTransactionMonitor([bitcoin('bc1qa')]);
    FakeWebSocket.all[0]?.serverCloses(1013);
    // First reconnect: half of 2 s fixed, the random half drawn as 0.
    vi.advanceTimersByTime(999);
    expect(FakeWebSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.all).toHaveLength(2);

    FakeWebSocket.all[1]?.serverOpens();
    FakeWebSocket.all[1]?.serverCloses(1006);
    // Opened but never answered: the second reconnect waits half of 4 s.
    vi.advanceTimersByTime(1999);
    expect(FakeWebSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.all).toHaveLength(3);

    FakeWebSocket.all[2]?.serverOpens();
    FakeWebSocket.all[2]?.serverSends({ pong: true });
    FakeWebSocket.all[2]?.serverCloses(1005);
    // Answered: the backoff starts over at half of 2 s.
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.all).toHaveLength(4);
    // Every attempt is on the list the e2e fixture reads, the failed ones too.
    expect(Reflect.get(globalThis, monitorSocketLogKey)).toEqual(
      Array.from({ length: 4 }, () => 'wss://api.ordpool.space/api/v1/ws')
    );
  });

  it('closes the old socket for good when the addresses move to another network', () => {
    const monitor = createBitcoinTransactionMonitor([bitcoin('bc1qa')]);
    monitor.syncAddresses([bitcoin('tb1qa', 'https://mempool.space/testnet4/api')]);
    expect(FakeWebSocket.all.map(ws => ws.url)).toEqual([
      'wss://api.ordpool.space/api/v1/ws',
      'wss://mempool.space/testnet4/api/v1/ws',
    ]);
    vi.advanceTimersByTime(120_000);
    expect(FakeWebSocket.all).toHaveLength(2);
  });

  it('keeps the socket when the same addresses are synced again, and closes it when none are left', () => {
    const monitor = createBitcoinTransactionMonitor([bitcoin('bc1qa')]);
    monitor.syncAddresses([bitcoin('bc1qa')]);
    expect(FakeWebSocket.all).toHaveLength(1);
    monitor.syncAddresses([]);
    expect(FakeWebSocket.all[0]?.readyState).toBe(FakeWebSocket.CLOSED);
    vi.advanceTimersByTime(120_000);
    expect(FakeWebSocket.all).toHaveLength(1);
  });

  it('logs a refused subscription as an error', () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    createBitcoinTransactionMonitor([bitcoin('bc1qa')]);
    FakeWebSocket.all[0]?.serverOpens();
    FakeWebSocket.all[0]?.serverSends({
      'track-addresses-error': 'too many addresses requested',
    });
    expect(error).toHaveBeenCalledWith(
      'Bitcoin transaction monitor: subscription refused, ',
      'too many addresses requested'
    );
  });
});

describe('the notification of a confirmed transaction', () => {
  const address = 'bc1qa';
  const received = {
    'multi-address-transactions': {
      [address]: {
        mempool: [],
        removed: [],
        confirmed: [
          {
            txid: 'a'.repeat(64),
            vin: [],
            vout: [{ scriptpubkey_address: address, value: 100_000 }],
            fee: 100,
            status: { confirmed: true, block_height: 840_000 },
          },
        ],
      },
    },
  };

  async function notificationFor(monitored: MonitoredAddress) {
    const create = vi.fn();
    vi.stubGlobal('chrome', {
      notifications: { create },
      runtime: { getURL: (path: string) => path },
    });
    createBitcoinTransactionMonitor([monitored]);
    FakeWebSocket.all[0]?.serverOpens();
    FakeWebSocket.all[0]?.serverSends(received);
    await vi.advanceTimersByTimeAsync(0);
    expect(create).toHaveBeenCalledTimes(1);
    return create.mock.calls[0]?.[0].message;
  }

  beforeEach(() => {
    vi.mocked(fetchOrdpoolPrices).mockReset();
  });

  it('names the value in dollars', async () => {
    vi.mocked(fetchOrdpoolPrices).mockResolvedValue({ time: 1_795_878_000, USD: 59_273 });
    expect(await notificationFor(bitcoin(address))).toBe('Account 1 received 0.001 BTC ($59.27)');
  });

  it('names the BTC alone without a price', async () => {
    vi.mocked(fetchOrdpoolPrices).mockRejectedValue(new Error('ordpool prices: HTTP 503'));
    expect(await notificationFor(bitcoin(address))).toBe('Account 1 received 0.001 BTC');
  });

  it('names the BTC alone, and asks for no price, where the coins have no value in dollars', async () => {
    const monitored = { ...bitcoin(address), hasDollarValue: false };
    expect(await notificationFor(monitored)).toBe('Account 1 received 0.001 BTC');
    expect(fetchOrdpoolPrices).not.toHaveBeenCalled();
  });
});
