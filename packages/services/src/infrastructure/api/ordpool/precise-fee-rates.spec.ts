import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('preciseFeesUrl', () => {
  it.each([
    ['mainnet', MAINNET_URL],
    ['testnet', 'https://mempool.space/testnet/api/v1/fees/precise'],
    ['testnet4', 'https://mempool.space/testnet4/api/v1/fees/precise'],
    ['signet', 'https://mempool.space/signet/api/v1/fees/precise'],
  ] as const)('asks for the %s rates at %s', (networkId, url) => {
    const { bitcoinNetwork, bitcoinUrl } = defaultNetworksKeyedById[networkId].chain.bitcoin;
    expect(preciseFeesUrl(bitcoinNetwork, bitcoinUrl)).toBe(url);
  });

  it('asks ordpool for mainnet rates whatever bitcoin API the network names', () => {
    expect(preciseFeesUrl('mainnet', 'https://example.com/api')).toBe(MAINNET_URL);
  });

  it('asks mempool.space’s public test API whatever bitcoin API a test network names', () => {
    expect(preciseFeesUrl('testnet3', 'https://example.com/api')).toBe(
      'https://mempool.space/testnet/api/v1/fees/precise'
    );
    expect(preciseFeesUrl('testnet4', 'https://example.com/api')).toBe(
      'https://mempool.space/testnet4/api/v1/fees/precise'
    );
    expect(preciseFeesUrl('signet', 'https://example.com/api')).toBe(
      'https://mempool.space/signet/api/v1/fees/precise'
    );
  });

  it('asks a regtest network’s own bitcoin API, the only one that knows its mempool', () => {
    expect(preciseFeesUrl('regtest', 'http://localhost:3010/api/proxy')).toBe(
      'http://localhost:3010/api/proxy/v1/fees/precise'
    );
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
