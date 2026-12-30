import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { UtxosService } from '../../../utxos/utxos.service';
import type { SettingsService } from '../../settings/settings.service';
import outputWithoutCat from '../cat21-ord/__fixtures__/output-without-cat.json';
import { Cat21OrdApiClient } from '../cat21-ord/cat21-ord-api.client';
import { AddressScanService } from './address-scan.service';

/**
 * The order and the cost of address scans across accounts, on the context's
 * real limiter (50 requests per 10 s, 2 at once) and fake timers. The bitcoin
 * API is a fake Esplora on `fetch`, the scan's only IO boundary. Addresses
 * are named `<descriptor>-<chain>-<index>` here (derivation is mocked), so
 * each request shows whose it is; the derivation itself is pinned in
 * `address-scan.spec.ts`.
 */

vi.mock('@leather.io/bitcoin', async importOriginal => {
  const real = await importOriginal<typeof import('@leather.io/bitcoin')>();
  return {
    ...real,
    deriveAddressAt: ({
      accountDescriptor,
      changeIndex,
      addressIndex,
    }: {
      accountDescriptor: string;
      changeIndex: number;
      addressIndex: number;
    }) => ({
      address: `${accountDescriptor}-${changeIndex}-${addressIndex}`,
      path: `m/84'/0'/0'/${changeIndex}/${addressIndex}`,
    }),
  };
});

const FUNDED = 'a-wpkh-0-0';
const FUNDING_TXID = 'ab'.repeat(32);

const settings: SettingsService = {
  getSettings: () => ({
    network: defaultNetworksKeyedById.mainnet,
    quoteCurrency: 'USD',
    assetVisibility: {},
  }),
};

interface SeenRequest {
  at: number;
  address: string;
  status: number;
}

let requests: SeenRequest[];

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** Account `a`'s receive address 0 holds one coin, or answers 503 on every lookup. */
function installFakeEsplora(fundedFails: boolean) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(input => {
    const url = new URL(urlOf(input));
    const [, address = '', kind] = /\/address\/([^/]+)\/(txs|utxo)$/u.exec(url.pathname) ?? [];
    const funded = decodeURIComponent(address) === FUNDED;
    const status = funded && fundedFails ? 503 : 200;
    requests.push({ at: Date.now(), address: decodeURIComponent(address), status });
    if (status !== 200) return Promise.resolve(new Response('busy', { status }));
    let body: unknown = [];
    if (funded && kind === 'txs' && !url.searchParams.has('after_txid')) {
      body = [
        {
          txid: FUNDING_TXID,
          status: { confirmed: true, block_height: 900_000 },
          vin: [],
          vout: [{ scriptpubkey_address: FUNDED, value: 1_234_567 }],
        },
      ];
    }
    if (funded && kind === 'utxo') {
      body = [
        {
          txid: FUNDING_TXID,
          vout: 0,
          value: 1_234_567,
          status: { confirmed: true, block_height: 900_000 },
        },
      ];
    }
    return Promise.resolve(
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    );
  });
}

function accountOf(name: string) {
  return {
    id: { fingerprint: 'f00dbabe', accountIndex: name.charCodeAt(0) },
    bitcoin: { nativeSegwitDescriptor: `${name}-wpkh`, taprootDescriptor: `${name}-tr` },
  };
}

function requestsOf(name: string): SeenRequest[] {
  return requests.filter(r => r.address.startsWith(`${name}-`));
}

// Each scenario starts an hour after the last, so the shared limiter's window
// holds none of the earlier starts.
let clock = Date.UTC(2026, 0, 1);

beforeEach(() => {
  requests = [];
  clock += 3_600_000;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: clock });
});
afterEach(async () => {
  // Every queued request settles before the next scenario.
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function services() {
  const addressScan = new AddressScanService(settings);
  const cat21Ord: Cat21OrdApiClient = Object.create(Cat21OrdApiClient.prototype);
  vi.spyOn(cat21Ord, 'fetchOutput').mockResolvedValue(outputWithoutCat);
  return { addressScan, utxos: new UtxosService(addressScan, settings, cat21Ord) };
}

/** When each read settled, in ms after the scenario started. */
async function settleTimes(reads: Record<string, Promise<unknown>>) {
  const started = Date.now();
  const done: Record<string, number> = {};
  for (const [name, read] of Object.entries(reads)) {
    void read.then(
      () => (done[name] = Date.now() - started),
      () => (done[name] = Date.now() - started)
    );
  }
  for (
    let step = 0;
    step < 240 && Object.keys(done).length < Object.keys(reads).length;
    step += 1
  ) {
    await vi.advanceTimersByTimeAsync(250);
  }
  return done;
}

/**
 * Home reads account `a` three times (total, available, the Bitcoin row); the
 * switcher opens 2 s later and reads `b` and `c`.
 */
async function homeThenSwitcher(fundedFails: boolean) {
  installFakeEsplora(fundedFails);
  const { utxos } = services();
  const started = Date.now();
  const homeReads = [0, 1, 2].map(() => utxos.getAccountUtxos({ account: accountOf('a') }));
  for (const read of homeReads) read.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(2_000);
  const done = await settleTimes({
    b: utxos.getAccountUtxos({ account: accountOf('b') }),
    c: utxos.getAccountUtxos({ account: accountOf('c') }),
  });
  const firstFailure = requests.findIndex(r => r.status !== 200);
  return {
    b: done.b + 2_000,
    c: done.c + 2_000,
    aRequests: requestsOf('a').length,
    aRequestsAfterFailure:
      firstFailure === -1
        ? 0
        : requests.slice(firstFailure + 1).filter(r => r.address.startsWith('a-')).length,
    started,
  };
}

describe('AddressScanService: a failed descriptor scan aborts its sibling', () => {
  it('when the native segwit scan answers 503, the taproot scan of the account stops', async () => {
    const failing = await homeThenSwitcher(true);
    // Only the requests already on their way while the 503 travels up through
    // the scan: a handful, never the rest of the 80 a full scan of the
    // account would ask.
    expect(failing.aRequestsAfterFailure).toBeLessThanOrEqual(6);
    expect(failing.aRequests).toBeLessThanOrEqual(8);
  });

  // The sibling abort itself is pinned by the request count above; this pins
  // that a failing account holds the other accounts back no longer than a
  // loading one, which reads its 82 requests in full.
  it('other accounts finish no later than when the account loads', async () => {
    const failing = await homeThenSwitcher(true);
    await vi.runAllTimersAsync();
    clock += 3_600_000;
    vi.setSystemTime(clock);
    requests = [];
    const loaded = await homeThenSwitcher(false);
    // A loaded account a scans both descriptors in full: 82 requests.
    expect(loaded.aRequests).toBe(82);
    expect(failing.b).toBeLessThanOrEqual(loaded.b);
    expect(failing.c).toBeLessThanOrEqual(loaded.c);
  });

  it('a shared scan runs on while another caller still waits for it', async () => {
    installFakeEsplora(false);
    const { addressScan } = services();
    const leaving = new AbortController();
    const left = addressScan.scan('b-wpkh', leaving.signal);
    const staying = addressScan.scan('b-wpkh');
    leaving.abort();
    await expect(left).rejects.toMatchObject({ name: 'AbortError' });
    await vi.runAllTimersAsync();
    const scan = await staying;
    // A full scan of an unused descriptor: 20 receive and 20 change addresses.
    expect(scan.used).toEqual([]);
    expect(requestsOf('b').length).toBe(40);
  });

  it('the last caller to leave ends the scan', async () => {
    installFakeEsplora(false);
    const { addressScan } = services();
    const leaving = new AbortController();
    const left = addressScan.scan('b-wpkh', leaving.signal);
    leaving.abort();
    await expect(left).rejects.toMatchObject({ name: 'AbortError' });
    await vi.runAllTimersAsync();
    expect(requestsOf('b').length).toBeLessThanOrEqual(2);
  });
});

describe('AddressScanService: the active account first', () => {
  /** `b` and `c` scan cold in the background; 1 s later the user switches to `d`. */
  async function switchWhileTwoScan() {
    installFakeEsplora(false);
    const { addressScan, utxos } = services();
    const background = {
      b: utxos.getAccountUtxos({ account: accountOf('b') }),
      c: utxos.getAccountUtxos({ account: accountOf('c') }),
    };
    await vi.advanceTimersByTimeAsync(1_000);
    addressScan.setActiveDescriptors(['d-wpkh', 'd-tr']);
    const switchedAt = Date.now();
    const done = await settleTimes({
      ...background,
      d: utxos.getAccountUtxos({ account: accountOf('d') }),
    });
    const firstD = requests.findIndex(r => r.address.startsWith('d-'));
    const lastBackground = Math.max(
      ...requests.flatMap((r, index) =>
        r.address.startsWith('b-') || r.address.startsWith('c-') ? [index] : []
      )
    );
    return { done, switchedAt, firstD, lastBackground };
  }

  it('with two cold background scans queued, the active account starts before their rest', async () => {
    const { firstD, lastBackground } = await switchWhileTwoScan();
    expect(firstD).toBeGreaterThan(-1);
    expect(firstD).toBeLessThan(lastBackground);
    // Every one of d's 80 requests goes before the 110 b and c still had queued.
    const dIndices = requests.flatMap((r, index) => (r.address.startsWith('d-') ? [index] : []));
    expect(dIndices).toHaveLength(80);
    expect(Math.max(...dIndices)).toBeLessThan(lastBackground);
  });

  it('the active account finishes in about the time of one cold scan', async () => {
    const { done } = await switchWhileTwoScan();
    // One cold scan is 80 requests: two windows of the 50-per-10-s budget.
    // The window d starts in is already spent by b and c, so d needs until the
    // third window opens; behind b and c's 160 requests it would need a fifth.
    expect(done.d).toBeLessThanOrEqual(20_000);
    expect(done.d).toBeLessThan(done.b);
    expect(done.d).toBeLessThan(done.c);
  });
});
