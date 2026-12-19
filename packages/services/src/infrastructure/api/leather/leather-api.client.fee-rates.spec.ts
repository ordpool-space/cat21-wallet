import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { httpCacheConfig } from '../../cache/http-cache.config';
import { HttpCacheService } from '../../cache/http-cache.service';
import { RateLimiterService } from '../../rate-limiter/rate-limiter.service';
import type { SettingsService } from '../../settings/settings.service';
import { LeatherApiClient } from './leather-api.client';

/**
 * Seam: every bitcoin fee rate of the wallet (send fee list, custom fee, max
 * spend, fee increase) reaches it through `fetchBitcoinFeeRates`. Those rates
 * are the precise ones of ordpool (mainnet) and mempool (test networks), so a
 * quiet mempool offers 0.373 sat/vB, not a
 * whole number rounded up.
 */

// A real answer of https://api.ordpool.space/api/v1/fees/precise,
// captured 2026-12-08T15:06:23Z with curl.
const CAPTURED_PRECISE_FEES =
  '{"fastestFee":1.501,"halfHourFee":0.834,"hourFee":0.373,"economyFee":0.2,"minimumFee":0.1}';

class PassThroughCache extends HttpCacheService {
  fetchWithCacheInternal<T>(_key: unknown[], fetchFn: () => Promise<T>): Promise<T> {
    return fetchFn();
  }
  clearInternal(): Promise<void> {
    return Promise.resolve();
  }
}

function clientOn(networkId: 'mainnet' | 'testnet4' | 'signet'): LeatherApiClient {
  const settings: SettingsService = {
    getSettings: () => ({
      network: defaultNetworksKeyedById[networkId],
      quoteCurrency: 'USD',
      assetVisibility: {},
    }),
  };
  return new LeatherApiClient(
    new PassThroughCache(),
    settings,
    { environment: 'production' },
    new RateLimiterService(settings)
  );
}

function requestedUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LeatherApiClient.fetchBitcoinFeeRates', () => {
  it.each([
    ['mainnet', 'https://api.ordpool.space/api/v1/fees/precise'],
    ['testnet4', 'https://mempool.space/testnet4/api/v1/fees/precise'],
    ['signet', 'https://mempool.space/signet/api/v1/fees/precise'],
  ] as const)('on %s reads the precise rates of %s', async (networkId, url) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(CAPTURED_PRECISE_FEES, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const rates = await clientOn(networkId).fetchBitcoinFeeRates({ skipCache: true });

    expect(fetchMock.mock.calls.map(([input]) => requestedUrl(input))).toEqual([url]);
    expect(rates).toEqual({
      high: { rate: 1.501 },
      standard: { rate: 0.834 },
      low: { rate: 0.373 },
    });
  });
});

describe('the fee-rate cache', () => {
  it('serves one answer for a minute', () => {
    expect(httpCacheConfig['leather-api-bitcoin-fee-rates'].ttl).toBe(60_000);
  });
});
