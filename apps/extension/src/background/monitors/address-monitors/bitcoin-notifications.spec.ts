import { browserStorage } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '@shared/logger';
import { getRootState } from '@shared/storage/get-root-state';

import { createBitcoinTransactionMonitor } from './bitcoin-transaction-monitor';

/* A confirmed transaction, from the message of the bitcoin API to the notification of the
   browser. The setting is read from the stored state, as the service worker reads it. */

const prices = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@leather.io/services', () => ({ fetchOrdpoolPrices: prices.read }));

const own = 'bc1qa';
const other = 'bc1qb';
const create = vi.fn();
const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
let sockets = new Array<OpenSocket>();
let storage = browserStorage();

class OpenSocket {
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() {
    sockets.push(this);
  }
}

function rootWith(settings: object) {
  return { 'persist:root': { ...storedRoot(), settings } };
}

const paidToOwn = { from: other, to: own };
const paidByOwn = { from: own, to: other };

/** The bitcoin API tells of a confirmed transaction, over 50 000 sats unless said. */
function tellOf({ from, to }: typeof paidToOwn, value = 50_000) {
  const transaction = {
    txid: 'a1'.repeat(32),
    vin: [{ prevout: { scriptpubkey_address: from } }],
    vout: [{ scriptpubkey_address: to, value }],
    fee: 200,
    status: { confirmed: true, block_height: 900_000 },
  };
  const changes = { [own]: { mempool: [], confirmed: [transaction], removed: [] } };
  sockets[0]?.onmessage?.({ data: JSON.stringify({ 'multi-address-transactions': changes }) });
}

/** What the browser was asked to show, once it was. */
async function notified() {
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  expect(create).toHaveBeenCalledTimes(1);
  return create.mock.lastCall?.[0];
}

/** The log says why there is no amount, and names neither the amount nor an address. */
function expectLogged(kind: string) {
  expect(logged.mock.calls).toEqual([['Unable to read whether amounts are hidden, ', kind]]);
}

beforeEach(() => {
  sockets = [];
  create.mockReset();
  logged.mockClear();
  prices.read.mockReset().mockResolvedValue({ USD: 50_000 });
  storage = browserStorage({ local: rootWith({ isPrivateMode: false }) });
  vi.stubGlobal('WebSocket', OpenSocket);
  vi.stubGlobal('chrome', {
    storage: storage.chromeStorage,
    runtime: { getURL: (path: string) => path },
    notifications: { create },
  });
  createBitcoinTransactionMonitor([
    {
      chain: 'bitcoin',
      accountIndex: 1,
      isCurrent: true,
      address: own,
      bitcoinUrl: 'https://api.ordpool.space/api',
    },
  ]);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the notification of a transaction', () => {
  it.each([
    ['received', 'with a price', paidToOwn, 'Account 2 received 50\u00a0000\u00a0sats ($25.00)'],
    ['received', 'without a price', paidToOwn, 'Account 2 received 50\u00a0000\u00a0sats'],
    ['sent', 'with a price', paidByOwn, 'Account 2 sent 50\u00a0000\u00a0sats ($25.00)'],
    ['sent', 'without a price', paidByOwn, 'Account 2 sent 50\u00a0000\u00a0sats'],
  ])('names the amount while amounts are shown: %s, %s', async (verb, price, change, message) => {
    if (price === 'without a price') prices.read.mockRejectedValue(new Error('HTTP 503'));
    tellOf(change);
    expect(await notified()).toMatchObject({ title: `You ${verb} Bitcoin!`, message });
  });

  it.each([
    [999_999, '999\u00a0999\u00a0sats ($500.00)'],
    [1_000_000, '0.01000000\u00a0BTC ($500.00)'],
  ])('names %d sats in the unit of their size', async (sats, amount) => {
    tellOf(paidToOwn, sats);
    expect(await notified()).toHaveProperty('message', `Account 2 received ${amount}`);
  });

  it('names the amount in a wallet that never had the setting', async () => {
    await storage.local.put(rootWith({}));
    tellOf(paidToOwn);
    expect(await notified()).toHaveProperty(
      'message',
      'Account 2 received 50\u00a0000\u00a0sats ($25.00)'
    );
  });

  it.each([
    ['received', 'with a price', paidToOwn],
    ['received', 'without a price', paidToOwn],
    ['sent', 'with a price', paidByOwn],
    ['sent', 'without a price', paidByOwn],
  ])('names no amount while amounts are hidden: %s, %s', async (verb, price, change) => {
    if (price === 'without a price') prices.read.mockRejectedValue(new Error('HTTP 503'));
    await storage.local.put(rootWith({ isPrivateMode: true }));
    tellOf(change);
    expect(await notified()).toEqual({
      type: 'basic',
      iconUrl: 'assets/icons/cat21-icon-128.png',
      title: `You ${verb} Bitcoin!`,
      message: `Account 2 ${verb} bitcoin`,
      priority: 0,
    });
  });

  it('names no amount when the browser does not answer from its storage', async () => {
    storage.local.before.set('get', () => Promise.reject(new Error(`50000 to ${own}`)));
    tellOf(paidToOwn);
    expect(await notified()).toHaveProperty('message', 'Account 2 received bitcoin');
    expectLogged('RootStateUnreadableError');
  });

  it.each([
    ['is damaged', 'damaged', 'RootStateUnreadableError'],
    ['has no settings', storedRoot(), 'TypeError'],
    ['is not there', null, 'RootStateUnreadableError'],
  ])('names no amount when the stored state %s', async (_, root, kind) => {
    await storage.local.put({ 'persist:root': root });
    tellOf(paidByOwn);
    expect(await notified()).toHaveProperty('message', 'Account 2 sent bitcoin');
    expectLogged(kind);
  });

  it.each([
    [true, 'Account 2 received bitcoin'],
    [false, 'Account 2 received 50\u00a0000\u00a0sats ($25.00)'],
  ])('follows a setting changed while the monitor runs (hidden: %s)', async (isHidden, message) => {
    await storage.local.put(rootWith({ isPrivateMode: !isHidden }));
    tellOf(paidToOwn);
    await notified();
    create.mockReset();
    await storage.local.put(rootWith({ isPrivateMode: isHidden }));
    tellOf(paidToOwn);
    expect(await notified()).toHaveProperty('message', message);
  });

  it.each([
    [true, 'Account 2 received bitcoin'],
    [false, 'Account 2 received 50\u00a0000\u00a0sats ($25.00)'],
  ])(
    'follows a setting changed while it waits for the price (hidden: %s)',
    async (isHidden, message) => {
      await storage.local.put(rootWith({ isPrivateMode: !isHidden }));
      const price = Promise.withResolvers<{ USD: number }>();
      prices.read.mockReturnValue(price.promise);
      tellOf(paidToOwn);
      // A read that began with the message has its answer by now.
      await getRootState();
      await storage.local.put(rootWith({ isPrivateMode: isHidden }));
      expect(create).not.toHaveBeenCalled();
      price.resolve({ USD: 50_000 });
      expect(await notified()).toHaveProperty('message', message);
    }
  );

  it('logs that the browser refused it', async () => {
    const refusal = new Error('refused');
    create.mockRejectedValue(refusal);
    tellOf(paidToOwn);
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
    expect(logged.mock.calls).toEqual([['Unable to show a notification, ', refusal]]);
  });
});
