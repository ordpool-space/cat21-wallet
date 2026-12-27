import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { HttpCacheService } from '../../cache/http-cache.service';
import { OrdpoolFeeRatesClient } from './ordpool-fee-rates.client';
import { fetchPreciseFeeRates, preciseFeesUrl } from './precise-fee-rates';

// A real answer of https://api.ordpool.space/api/v1/fees/precise,
// captured 2026-12-08T15:06:23Z with curl.
const CAPTURED_PRECISE_FEES =
  '{"fastestFee":1.501,"halfHourFee":0.834,"hourFee":0.373,"economyFee":0.2,"minimumFee":0.1}';

const MAINNET_URL = 'https://api.ordpool.space/api/v1/fees/precise';

function jsonResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

class NoCache extends HttpCacheService {
  fetchWithCacheInternal<T>(_key: unknown[], fetchFn: () => Promise<T>): Promise<T> {
    return fetchFn();
  }
  clearInternal(): Promise<void> {
    return Promise.resolve();
  }
}

/** Where a wallet asks for its rates on `networkId` with the bitcoin API the person entered. */
async function askedWithEnteredApi(
  networkId: 'mainnet' | 'testnet' | 'testnet4' | 'signet' | 'regtest',
  bitcoinUrl: string
) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(CAPTURED_PRECISE_FEES));
  vi.stubGlobal('fetch', fetchMock);
  const builtIn = defaultNetworksKeyedById[networkId];
  const network = {
    ...builtIn,
    chain: { ...builtIn.chain, bitcoin: { ...builtIn.chain.bitcoin, bitcoinUrl } },
  };
  const client = new OrdpoolFeeRatesClient(new NoCache(), {
    getSettings: () => ({ network, quoteCurrency: 'USD', assetVisibility: {} }),
  });
  await client.fetchBitcoinFeeRates();
  return fetchMock.mock.calls.map(([url]) => url);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('preciseFeesUrl', () => {
  it.each([
    ['mainnet', MAINNET_URL],
    ['testnet', 'https://mempool.space/testnet/api/v1/fees/precise'],
    ['testnet4', 'https://mempool.space/testnet4/api/v1/fees/precise'],
    ['signet', 'https://mempool.space/signet/api/v1/fees/precise'],
    ['regtest', 'http://localhost:3011/v1/fees/precise'],
  ] as const)('asks for the %s rates at %s', (networkId, url) => {
    expect(preciseFeesUrl(defaultNetworksKeyedById[networkId].chain.bitcoin.bitcoinUrl)).toBe(url);
  });
});

describe('the rates of a network the person entered', () => {
  it('come on mainnet from the server on this computer it names, not from ordpool', async () => {
    expect(await askedWithEnteredApi('mainnet', 'http://localhost:3999/api')).toEqual([
      'http://localhost:3999/api/v1/fees/precise',
    ]);
  });

  it('come on each test network from the server on this computer it names, not from the public test API', async () => {
    expect(await askedWithEnteredApi('testnet', 'http://localhost:3103/api')).toEqual([
      'http://localhost:3103/api/v1/fees/precise',
    ]);
    expect(await askedWithEnteredApi('testnet4', 'http://localhost:3104/api')).toEqual([
      'http://localhost:3104/api/v1/fees/precise',
    ]);
    expect(await askedWithEnteredApi('signet', 'http://localhost:3105/api')).toEqual([
      'http://localhost:3105/api/v1/fees/precise',
    ]);
  });

  it('come on regtest from the server on this computer it names, not from the built-in regtest', async () => {
    expect(await askedWithEnteredApi('regtest', 'http://localhost:3010/api/proxy')).toEqual([
      'http://localhost:3010/api/proxy/v1/fees/precise',
    ]);
  });
});

describe('fetchPreciseFeeRates', () => {
  it('keeps the fraction of every tier: fastest is high, half hour standard, hour low', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(CAPTURED_PRECISE_FEES));
    vi.stubGlobal('fetch', fetchMock);

    const rates = await fetchPreciseFeeRates(MAINNET_URL);

    expect(fetchMock.mock.calls[0]?.[0]).toBe(MAINNET_URL);
    expect(rates).toEqual({
      high: { rate: 1.501 },
      standard: { rate: 0.834 },
      low: { rate: 0.373 },
    });
  });

  it('sends no identifier, only the request for the rates', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(CAPTURED_PRECISE_FEES));
    vi.stubGlobal('fetch', fetchMock);

    await fetchPreciseFeeRates(MAINNET_URL);

    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect([...headers.keys()]).toEqual(['accept']);
  });

  it('rejects an error answer, so no rate is offered', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('busy', { status: 503 }))
    );
    await expect(fetchPreciseFeeRates(MAINNET_URL)).rejects.toThrow('fee rates: HTTP 503');
  });

  it.each([
    ['a missing tier', '{"fastestFee":1.501,"halfHourFee":0.834}'],
    ['a zero rate', '{"fastestFee":1.501,"halfHourFee":0.834,"hourFee":0}'],
    ['a rate as text', '{"fastestFee":"1.501","halfHourFee":0.834,"hourFee":0.373}'],
    // Below the 0.1 sat/vB minimum relay fee of Bitcoin Core v29.1+ no node relays it.
    [
      'a rate below the minimum relay fee',
      '{"fastestFee":1.501,"halfHourFee":0.834,"hourFee":0.09}',
    ],
  ])('rejects an answer with %s', async (_case, body) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(body)));
    await expect(fetchPreciseFeeRates(MAINNET_URL)).rejects.toThrow();
  });
});
