import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveAddressAt } from '@leather.io/bitcoin';
import { defaultNetworksKeyedById } from '@leather.io/models';
import type { SlidingWindowLimiter } from '@leather.io/utils';

import {
  BitcoinTransactionsService,
  accountTransactionsOf,
} from '../../../transactions/bitcoin-transactions.service';
import { UtxosService } from '../../../utxos/utxos.service';
import { getOutboundUtxos } from '../../../utxos/utxos.utils';
import type { SettingsService } from '../../settings/settings.service';
import outputWithoutCat from '../cat21-ord/__fixtures__/output-without-cat.json';
import { Cat21OrdApiClient } from '../cat21-ord/cat21-ord-api.client';
import { MempoolApiClient } from '../mempool/mempool-api.client';
import { mempoolTransactionSchema } from '../mempool/mempool-api.schema';
import { ADDRESS_GAP_LIMIT, type DescriptorScan, scanDescriptor } from './address-scan';
import { AddressScanService } from './address-scan.service';
import { EsploraReadError, createEsploraAddressClient } from './esplora-address.client';

/**
 * The account's coins and history come from the network's own Esplora API,
 * one derived address per request. The network is answered by a fake Esplora
 * on `fetch` (the scan's only IO boundary); `axios` is spied too, so a request
 * built any other way would show.
 *
 * The descriptors are the e2e lane's mainnet test account
 * (`tests/fixtures/live-net/`), the account whose descriptor the wallet must
 * never send anywhere.
 */

const BITCOIN_URL = 'https://api.ordpool.space/api';
const E2E_WPKH =
  'wpkh(xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8)';
const E2E_TR =
  'tr(xpub6C4MQD2bVDTfdnVe5AYKB6gE7BE4yQeKBRgukQ4Hi3phDB5fCYKEAdViQ2n7kZQ1t728QV4wKGgiR5qGigjNNrm5DCGWYUZDRVNWYb8ZWGK)';

function addressAt(descriptor: string, chain: 0 | 1, index: number): string {
  return deriveAddressAt({
    accountDescriptor: descriptor,
    network: 'mainnet',
    changeIndex: chain,
    addressIndex: index,
  }).address;
}

/** An Esplora transaction paying `value` to `to`, spending `spends` (address, value) coins. */
function esploraTx(
  txid: string,
  to: string,
  value: number,
  spends: { address: string; value: number; txid: string; vout: number }[] = [],
  blockHeight?: number
) {
  return mempoolTransactionSchema.parse({
    txid,
    status:
      blockHeight === undefined
        ? { confirmed: false }
        : { confirmed: true, block_height: blockHeight },
    vin: spends.map(s => ({
      txid: s.txid,
      vout: s.vout,
      prevout: { scriptpubkey_address: s.address, value: s.value },
    })),
    vout: [{ scriptpubkey_address: to, value }],
  });
}

interface FakeEsplora {
  txs: Map<string, unknown[]>;
  utxos: Map<string, unknown[]>;
  /** Answers the request with this number (1-based) with the given response. */
  failAt?: { n: number; response(): Response };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

let requests: { url: string; headers: [string, string][] }[];
let axiosCalls: () => number;

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function installFakeEsplora(fake: FakeEsplora) {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
    Promise.resolve(answer(fake, urlOf(input), init))
  );
}

function answer(fake: FakeEsplora, url: string, init: RequestInit | undefined): Response {
  requests.push({ url, headers: [...new Headers(init?.headers).entries()] });
  if (fake.failAt && requests.length === fake.failAt.n) return fake.failAt.response();
  const match = /\/address\/([^/?]+)\/(txs|utxo)$/u.exec(new URL(url).pathname);
  if (!match) return json({ error: 'not found' }, 404);
  const [, address, kind] = match;
  if (kind === 'utxo') return json(fake.utxos.get(address) ?? []);
  if (new URL(url).searchParams.has('after_txid')) return json([]);
  return json(fake.txs.get(address) ?? []);
}

beforeEach(() => {
  requests = [];
  const request = vi.spyOn(axios, 'request');
  const get = vi.spyOn(axios, 'get');
  axiosCalls = () => request.mock.calls.length + get.mock.calls.length;
});
afterEach(() => {
  vi.restoreAllMocks();
});

const unlimited: SlidingWindowLimiter = { run: task => task() };

function scan(descriptor: string, previous?: DescriptorScan['frontier']) {
  return scanDescriptor({
    descriptor,
    network: 'mainnet',
    client: createEsploraAddressClient({
      bitcoinUrl: BITCOIN_URL,
      limiter: unlimited,
      laneOf: () => 'background',
    }),
    previous,
    signal: undefined,
  });
}

/** The address index of every txs request on `chain`, in order. */
function askedIndices(descriptor: string, chain: 0 | 1): number[] {
  const byAddress = new Map<string, number>();
  for (let index = 0; index < 100; index += 1) {
    byAddress.set(addressAt(descriptor, chain, index), index);
  }
  return requests
    .map(r => /\/address\/([^/?]+)\/txs/u.exec(r.url)?.[1])
    .flatMap(address => {
      const index = address === undefined ? undefined : byAddress.get(address);
      return index === undefined ? [] : [index];
    });
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function settingsOn(networkId: 'mainnet'): SettingsService {
  return {
    getSettings: () => ({
      network: defaultNetworksKeyedById[networkId],
      quoteCurrency: 'USD',
      assetVisibility: {},
    }),
  };
}

describe('scanDescriptor: nothing on the wire but one address per request', () => {
  it('for the e2e descriptors, every URL and header carries no xpub, no descriptor and no X-Client-ID', async () => {
    const receive0 = addressAt(E2E_WPKH, 0, 0);
    installFakeEsplora({
      txs: new Map([[receive0, [esploraTx('a'.repeat(64), receive0, 50_000, [], 900_000)]]]),
      utxos: new Map([
        [
          receive0,
          [
            {
              txid: 'a'.repeat(64),
              vout: 0,
              value: 50_000,
              status: { confirmed: true, block_height: 900_000 },
            },
          ],
        ],
      ]),
    });
    const settings = settingsOn('mainnet');
    const addressScan = new AddressScanService(settings);
    // The cat probe asks cat21-ord, not the bitcoin API; it answers the captured
    // coin without a cat.
    const cat21Ord: Cat21OrdApiClient = Object.create(Cat21OrdApiClient.prototype);
    vi.spyOn(cat21Ord, 'fetchOutput').mockResolvedValue(outputWithoutCat);
    const utxos = new UtxosService(addressScan, settings, cat21Ord);
    const mempool: MempoolApiClient = Object.create(MempoolApiClient.prototype);
    const txs = new BitcoinTransactionsService(addressScan, mempool, settings);
    const account = {
      id: { fingerprint: 'f00dbabe', accountIndex: 0 },
      bitcoin: { nativeSegwitDescriptor: E2E_WPKH, taprootDescriptor: E2E_TR },
    };

    const scanning = Promise.all([
      utxos.getAccountUtxos({ account }),
      txs.getAccountTransactions(account),
    ]);
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
    const [totals, history] = await scanning;

    expect(totals.confirmed.map(u => u.address)).toEqual([receive0]);
    expect(history.map(tx => tx.txid)).toEqual(['a'.repeat(64)]);
    expect(requests.length).toBeGreaterThan(0);
    for (const { url, headers } of requests) {
      const parsed = new URL(url);
      expect(`${parsed.origin}/api`).toBe(BITCOIN_URL);
      expect(parsed.pathname).toMatch(/^\/api\/address\/(bc1[02-9ac-hj-np-z]+)\/(txs|utxo)$/u);
      expect([...parsed.searchParams.keys()].every(key => key === 'after_txid')).toBe(true);
      const wire = `${url} ${headers.map(([k, v]) => `${k}: ${v}`).join(' ')}`;
      expect(wire).not.toMatch(/[xt]pub[1-9A-HJ-NP-Za-km-z]{100,}/u);
      expect(wire).not.toContain('wpkh(');
      expect(wire).not.toContain('tr(');
      expect(wire.toLowerCase()).not.toContain('x-client-id');
    }
    expect(axiosCalls()).toBe(0);
  }, 60_000);
});

describe('scanDescriptor: gap limit 20 per chain', () => {
  it('uses the BIP44 gap limit of 20', () => {
    expect(ADDRESS_GAP_LIMIT).toBe(20);
  });

  it('used at 0 and 19: both found, the scan asks up to 39', async () => {
    const a0 = addressAt(E2E_WPKH, 0, 0);
    const a19 = addressAt(E2E_WPKH, 0, 19);
    installFakeEsplora({
      txs: new Map([
        [a0, [esploraTx('1'.repeat(64), a0, 1000, [], 900_000)]],
        [a19, [esploraTx('2'.repeat(64), a19, 2000, [], 900_001)]],
      ]),
      utxos: new Map(),
    });
    const result = await scan(E2E_WPKH);
    expect(result.used.map(a => a.index)).toEqual([0, 19]);
    expect(askedIndices(E2E_WPKH, 0)).toEqual(range(0, 39));
    expect(askedIndices(E2E_WPKH, 1)).toEqual(range(0, 19));
  });

  it('used at 0 and 21: index 21 is never asked', async () => {
    const a0 = addressAt(E2E_WPKH, 0, 0);
    const a21 = addressAt(E2E_WPKH, 0, 21);
    installFakeEsplora({
      txs: new Map([
        [a0, [esploraTx('1'.repeat(64), a0, 1000, [], 900_000)]],
        [a21, [esploraTx('2'.repeat(64), a21, 2000, [], 900_001)]],
      ]),
      utxos: new Map(),
    });
    const result = await scan(E2E_WPKH);
    expect(result.used.map(a => a.index)).toEqual([0]);
    expect(askedIndices(E2E_WPKH, 0)).toEqual(range(0, 20));
    expect(requests.some(r => r.url.includes(a21))).toBe(false);
  });

  it('an index-0-only descriptor costs 41 discovery requests', async () => {
    const a0 = addressAt(E2E_TR, 0, 0);
    installFakeEsplora({
      txs: new Map([[a0, [esploraTx('1'.repeat(64), a0, 1000, [], 900_000)]]]),
      utxos: new Map(),
    });
    await scan(E2E_TR);
    const discovery = requests.filter(r => /\/txs$/u.test(r.url));
    expect(discovery).toHaveLength(41);
    expect(requests.filter(r => /\/utxo$/u.test(r.url)).map(r => r.url)).toEqual([
      `${BITCOIN_URL}/address/${a0}/utxo`,
    ]);
  });

  it('a refresh asks the used addresses plus the first unused one per chain, and moves on', async () => {
    const a0 = addressAt(E2E_WPKH, 0, 0);
    const a1 = addressAt(E2E_WPKH, 0, 1);
    const fake: FakeEsplora = {
      txs: new Map([[a0, [esploraTx('1'.repeat(64), a0, 1000, [], 900_000)]]]),
      utxos: new Map(),
    };
    installFakeEsplora(fake);
    const full = await scan(E2E_WPKH);
    expect(full.frontier).toEqual({ receive: [0], change: [] });

    requests = [];
    const refreshed = await scan(E2E_WPKH, full.frontier);
    expect(askedIndices(E2E_WPKH, 0)).toEqual([0, 1]);
    expect(askedIndices(E2E_WPKH, 1)).toEqual([0]);
    expect(refreshed.frontier).toEqual({ receive: [0], change: [] });

    // Index 1 receives a payment: the next refresh finds it and asks index 2.
    fake.txs.set(a1, [esploraTx('3'.repeat(64), a1, 3000)]);
    requests = [];
    const moved = await scan(E2E_WPKH, refreshed.frontier);
    expect(askedIndices(E2E_WPKH, 0)).toEqual([0, 1, 2]);
    expect(moved.frontier).toEqual({ receive: [0, 1], change: [] });
  });

  it('a refresh of an unused descriptor asks index 0 of each chain once', async () => {
    installFakeEsplora({ txs: new Map(), utxos: new Map() });
    const { frontier } = await scan(E2E_WPKH, { receive: [], change: [] });
    expect(askedIndices(E2E_WPKH, 0)).toEqual([0]);
    expect(askedIndices(E2E_WPKH, 1)).toEqual([0]);
    expect(frontier).toEqual({ receive: [], change: [] });
  });

  // Payments go to receive index 0, cats to index 0 of the ordinals descriptor.
  it.each([
    ['payment', E2E_WPKH],
    ['ordinals', E2E_TR],
  ])('a refresh of the %s descriptor asks receive index 0 too, unused before', async (_l, xpub) => {
    const [a0, a1] = [addressAt(xpub, 0, 0), addressAt(xpub, 0, 1)];
    const fake: FakeEsplora = {
      txs: new Map(
        [a1, addressAt(xpub, 1, 1)].map(a => [a, [esploraTx('1'.repeat(64), a, 1000, [], 900_000)]])
      ),
      utxos: new Map(),
    };
    installFakeEsplora(fake);
    const full = await scan(xpub);
    expect(full.frontier).toEqual({ receive: [1], change: [1] });

    fake.txs.set(a0, [esploraTx('2'.repeat(64), a0, 546)]);
    fake.utxos.set(a0, [
      { txid: '2'.repeat(64), vout: 0, value: 546, status: { confirmed: false } },
    ]);
    requests = [];
    const refreshed = await scan(xpub, full.frontier);
    expect(askedIndices(xpub, 0)).toEqual([0, 1, 2]);
    // The change chain has no such address.
    expect(askedIndices(xpub, 1)).toEqual([1, 2]);
    expect(refreshed.frontier).toEqual({ receive: [0, 1], change: [1] });
    expect(refreshed.used[0].utxos.map(u => u.txid)).toEqual(['2'.repeat(64)]);
  });
});

describe('AddressScanService: a full scan after forgetFrontiers', () => {
  it('a scan in flight when the frontier is dropped neither serves the next caller nor writes its frontier back', async () => {
    const a0 = addressAt(E2E_TR, 0, 0);
    installFakeEsplora({
      txs: new Map([[a0, [esploraTx('1'.repeat(64), a0, 1000, [], 900_000)]]]),
      utxos: new Map(),
    });
    const service = new AddressScanService(settingsOn('mainnet'));
    await service.scan(E2E_TR);
    function discovery() {
      return requests.filter(r => /\/txs$/u.test(r.url)).length;
    }
    expect(discovery()).toBe(41);

    requests = [];
    const refresh = service.scan(E2E_TR);
    service.forgetFrontiers();
    const full = service.scan(E2E_TR);
    expect(full).not.toBe(refresh);
    await Promise.all([refresh, full]);
    // The refresh asks index 0 and 1 of the receive chain and index 0 of the
    // change chain; the full scan asks all 41 again.
    expect(discovery()).toBe(3 + 41);

    // The full scan's frontier stands: the next scan is a refresh again.
    requests = [];
    await service.scan(E2E_TR);
    expect(discovery()).toBe(3);
  }, 60_000);
});

describe('AddressScanService: the highest used index per chain', () => {
  it('is known after a scan, asks nothing, and outlives forgetFrontiers', async () => {
    const a3 = addressAt(E2E_TR, 0, 3);
    installFakeEsplora({
      txs: new Map([[a3, [esploraTx('1'.repeat(64), a3, 1000, [], 900_000)]]]),
      utxos: new Map(),
    });
    const service = new AddressScanService(settingsOn('mainnet'));
    expect(service.highestUsedIndices(E2E_TR)).toEqual({ receive: -1, change: -1 });
    await service.scan(E2E_TR);
    const asked = requests.length;
    expect(service.highestUsedIndices(E2E_TR)).toEqual({ receive: 3, change: -1 });
    service.forgetFrontiers();
    expect(service.highestUsedIndices(E2E_TR)).toEqual({ receive: 3, change: -1 });
    expect(service.highestUsedIndices(E2E_WPKH)).toEqual({ receive: -1, change: -1 });
    expect(requests).toHaveLength(asked);
  }, 60_000);

  it('readHighestUsedIndices waits for the first scan, and asks nothing after it', async () => {
    const a3 = addressAt(E2E_TR, 0, 3);
    installFakeEsplora({
      txs: new Map([[a3, [esploraTx('1'.repeat(64), a3, 1000, [], 900_000)]]]),
      utxos: new Map(),
    });
    const service = new AddressScanService(settingsOn('mainnet'));
    const running = service.scan(E2E_TR);
    await expect(service.readHighestUsedIndices(E2E_TR)).resolves.toEqual({
      receive: 3,
      change: -1,
    });
    await running;
    const asked = requests.length;
    await service.readHighestUsedIndices(E2E_TR);
    expect(requests).toHaveLength(asked);
    // One scan served both: the coins of the one used address were read once.
    expect(requests.filter(r => r.url.endsWith('/utxo'))).toHaveLength(1);
  }, 60_000);

  it('keeps the highest index when a later scan finds only a lower one', async () => {
    const [a0, a3] = [addressAt(E2E_TR, 0, 0), addressAt(E2E_TR, 0, 3)];
    const service = new AddressScanService(settingsOn('mainnet'));
    for (const address of [a3, a0]) {
      installFakeEsplora({
        txs: new Map([[address, [esploraTx('1'.repeat(64), address, 1000, [], 900_000)]]]),
        utxos: new Map(),
      });
      service.forgetFrontiers();
      await service.scan(E2E_TR);
    }
    expect(service.highestUsedIndices(E2E_TR)).toEqual({ receive: 3, change: -1 });
  }, 60_000);

  it('a refresh that finds receive index 0 used does not lower the highest index', async () => {
    const [a0, a3] = [addressAt(E2E_TR, 0, 0), addressAt(E2E_TR, 0, 3)];
    const service = new AddressScanService(settingsOn('mainnet'));
    function usedNow(...addresses: string[]) {
      installFakeEsplora({
        txs: new Map(addresses.map(a => [a, [esploraTx('1'.repeat(64), a, 1000, [], 900_000)]])),
        utxos: new Map(),
      });
    }
    usedNow(a3);
    await service.scan(E2E_TR);
    usedNow(a0, a3);
    expect((await service.scan(E2E_TR)).frontier.receive).toEqual([0, 3]);
    expect(service.highestUsedIndices(E2E_TR)).toEqual({ receive: 3, change: -1 });
    // Index 3 gone from the answers: a refresh finds index 0 alone.
    usedNow(a0);
    expect((await service.scan(E2E_TR)).frontier.receive).toEqual([0]);
    expect(service.highestUsedIndices(E2E_TR)).toEqual({ receive: 3, change: -1 });
  }, 60_000);
});

describe('scanDescriptor: fail closed', () => {
  const failures: [string, () => Response][] = [
    ['429', () => new Response('rate limited', { status: 429, headers: { 'Retry-After': '10' } })],
    ['503', () => new Response('busy', { status: 503, statusText: 'Service Unavailable' })],
    ['bad JSON', () => new Response('<html>', { status: 200 })],
    ['a wrong shape', () => json({ not: 'a list' })],
  ];

  it.each(failures)(
    'the 7th request answering %s rejects the whole scan',
    async (_name, response) => {
      installFakeEsplora({ txs: new Map(), utxos: new Map(), failAt: { n: 7, response } });
      const failed = scan(E2E_WPKH);
      await expect(failed).rejects.toBeInstanceOf(EsploraReadError);
      await expect(failed).rejects.toThrow(/^Bitcoin API \(https:\/\/api\.ordpool\.space\): /u);
      const message = await failed.catch((e: unknown) => (e instanceof Error ? e.message : ''));
      expect(message).not.toMatch(/bc1/u);
      // The other requests stop: no full gap walk runs after the failure.
      expect(requests.length).toBeLessThan(2 * ADDRESS_GAP_LIMIT);
      expect(requests.every(r => r.url.startsWith(`${BITCOIN_URL}/address/`))).toBe(true);
    }
  );

  it('a 429 names its Retry-After', async () => {
    installFakeEsplora({
      txs: new Map(),
      utxos: new Map(),
      failAt: { n: 1, response: failures[0][1] },
    });
    await expect(scan(E2E_WPKH)).rejects.toThrow('HTTP 429, retry after 10 s');
  });

  it('the coin read rejects: no partial set, no zero', async () => {
    installFakeEsplora({
      txs: new Map(),
      utxos: new Map(),
      failAt: { n: 30, response: failures[1][1] },
    });
    const settings = settingsOn('mainnet');
    const utxos = new UtxosService(
      new AddressScanService(settings),
      settings,
      Object.create(Cat21OrdApiClient.prototype)
    );
    const account = {
      id: { fingerprint: 'f00dbabe', accountIndex: 0 },
      bitcoin: { nativeSegwitDescriptor: E2E_WPKH, taprootDescriptor: E2E_TR },
    };
    await expect(utxos.getAccountUtxos({ account })).rejects.toThrow('HTTP 503');
  }, 60_000);
});

describe('account ownership', () => {
  it('a tx spending two wallet addresses has both inputs owned, and getOutboundUtxos returns both', () => {
    const a0 = addressAt(E2E_WPKH, 0, 0);
    const a1 = addressAt(E2E_WPKH, 0, 1);
    const fundA0 = esploraTx('1'.repeat(64), a0, 10_000, [], 900_000);
    const fundA1 = esploraTx('2'.repeat(64), a1, 20_000, [], 900_001);
    // Pending, spends both coins to someone else.
    const spend = esploraTx('3'.repeat(64), 'bc1qexternal', 29_000, [
      { address: a0, value: 10_000, txid: fundA0.txid, vout: 0 },
      { address: a1, value: 20_000, txid: fundA1.txid, vout: 0 },
    ]);
    const derivedPaths = new Map([
      [a0, "m/84'/0'/0'/0/0"],
      [a1, "m/84'/0'/0'/0/1"],
    ]);
    // Each address's history lists the spend; neither entry alone names both inputs.
    const scanned: DescriptorScan = {
      derivedPaths,
      used: [
        {
          address: a0,
          path: "m/84'/0'/0'/0/0",
          chain: 0,
          index: 0,
          txs: [spend, fundA0],
          utxos: [],
        },
        {
          address: a1,
          path: "m/84'/0'/0'/0/1",
          chain: 0,
          index: 1,
          txs: [spend, fundA1],
          utxos: [],
        },
      ],
      frontier: { receive: [0, 1], change: [] },
    };
    const txs = accountTransactionsOf([scanned]);
    const spent = txs.find(tx => tx.txid === spend.txid);
    expect(spent?.vin.map(vin => vin.owned)).toEqual([true, true]);
    const outbound = getOutboundUtxos(txs, 'f00dbabe');
    expect(outbound.map(u => `${u.txid}:${u.vout}:${u.address}`)).toEqual([
      `${fundA0.txid}:0:${a0}`,
      `${fundA1.txid}:0:${a1}`,
    ]);
    expect(txs.filter(tx => tx.txid === spend.txid)).toHaveLength(1);
  });

  it('owns an input across the account, from the other descriptor too', () => {
    const segwit = addressAt(E2E_WPKH, 0, 0);
    const taproot = addressAt(E2E_TR, 0, 0);
    const spend = esploraTx('4'.repeat(64), 'bc1qexternal', 1000, [
      { address: segwit, value: 600, txid: '5'.repeat(64), vout: 1 },
      { address: taproot, value: 600, txid: '6'.repeat(64), vout: 2 },
    ]);
    function only(address: string, path: string): DescriptorScan {
      return {
        derivedPaths: new Map([[address, path]]),
        used: [{ address, path, chain: 0, index: 0, txs: [spend], utxos: [] }],
        frontier: { receive: [0], change: [] },
      };
    }
    const txs = accountTransactionsOf([
      only(segwit, "m/84'/0'/0'/0/0"),
      only(taproot, "m/86'/0'/0'/0/0"),
    ]);
    expect(txs).toHaveLength(1);
    expect(txs[0].vin.map(vin => vin.owned)).toEqual([true, true]);
    expect(getOutboundUtxos(txs, 'f00dbabe').map(u => u.vout)).toEqual([1, 2]);
  });
});

describe('dedupe by outpoint', () => {
  it('confirmed plus unconfirmed copy of one outpoint: one coin, the confirmed one, counted once, probed once', async () => {
    const receive0 = addressAt(E2E_WPKH, 0, 0);
    const txid = 'c'.repeat(64);
    // Around a confirmation electrs lists the outpoint twice on
    // `/address/<a>/utxo`; the unconfirmed copy comes first here, so keeping
    // the first copy would keep the wrong one.
    installFakeEsplora({
      txs: new Map([[receive0, [esploraTx(txid, receive0, 50_000, [], 900_000)]]]),
      utxos: new Map([
        [
          receive0,
          [
            { txid, vout: 0, value: 50_000, status: { confirmed: false } },
            { txid, vout: 0, value: 50_000, status: { confirmed: true, block_height: 900_000 } },
          ],
        ],
      ]),
    });
    const settings = settingsOn('mainnet');
    const cat21Ord: Cat21OrdApiClient = Object.create(Cat21OrdApiClient.prototype);
    const probe = vi.spyOn(cat21Ord, 'fetchOutput').mockResolvedValue(outputWithoutCat);
    const utxos = new UtxosService(new AddressScanService(settings), settings, cat21Ord);
    const account = {
      id: { fingerprint: 'f00dbabe', accountIndex: 0 },
      bitcoin: { nativeSegwitDescriptor: E2E_WPKH, taprootDescriptor: E2E_TR },
    };

    const totals = await utxos.getAccountUtxos({ account });

    expect(totals.confirmed.map(u => `${u.txid}:${u.vout}:${u.height}`)).toEqual([
      `${txid}:0:900000`,
    ]);
    expect(totals.inbound).toEqual([]);
    expect(totals.available.map(u => `${u.txid}:${u.vout}`)).toEqual([`${txid}:0`]);
    expect(totals.available.reduce((sum, u) => sum + u.value, 0)).toBe(50_000);
    expect(probe.mock.calls.map(([outpoint]) => outpoint)).toEqual([`${txid}:0`]);
  }, 60_000);
});
