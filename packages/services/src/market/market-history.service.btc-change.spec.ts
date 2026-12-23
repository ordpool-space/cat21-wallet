import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { btcAsset, stxAsset } from '@leather.io/constants';
import { type Sip10Asset, defaultNetworksKeyedById } from '@leather.io/models';

import {
  fetchOrdpoolPrices,
  resetOrdpoolPricesCache,
} from '../infrastructure/api/ordpool/ordpool-prices';
import type { SettingsService } from '../infrastructure/settings/settings.service';
import { MarketHistoryService } from './market-history.service';

/* HACK -- Cat21: the BTC change over a day comes from ordpool's own prices:
   the current one against the one recorded at or before 24 hours ago, in
   USD. Prices are stubbed at `fetch`, their IO boundary, with real answers.
   Every other asset, period and quote currency has no source and rejects. */

// Real answers of https://api.ordpool.space, captured 2026-12-08 with curl:
// /api/v1/prices at 21:24:48Z, and
// /api/v1/historical-price?currency=USD&timestamp=1796677204 (24 hours before
// that answer's `time`) at 21:41:30Z.
const CAPTURED_PRICES =
  '{"time":1796763604,"USD":47461,"EUR":43687,"GBP":36580,"CAD":67725,"CHF":40648,"AUD":72213,"JPY":7653802}';
const CAPTURED_HISTORICAL_PRICE =
  '{"prices":[{"time":1796677200,"USD":47714}],"exchangeRates":{"USDEUR":0.92,"USDGBP":0.77,"USDCAD":1.43,"USDCHF":0.86,"USDAUD":1.52,"USDJPY":161.27}}';

function service(quoteCurrency: 'USD' | 'EUR' = 'USD'): MarketHistoryService {
  const settings: SettingsService = {
    getSettings: () => ({
      network: defaultNetworksKeyedById.mainnet,
      quoteCurrency,
      assetVisibility: {},
    }),
  };
  return new MarketHistoryService(settings);
}

function answer(body: string): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
}

/** The URL a `fetch` call asked for. */
function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function stubPrices(historical: Response) {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(input =>
      Promise.resolve(
        urlOf(input).includes('historical-price') ? historical : answer(CAPTURED_PRICES)
      )
    );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  // The clock stands at the time of the capture, so the price is current.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T21:24:48Z') });
  resetOrdpoolPricesCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MarketHistoryService BTC change over a day', () => {
  it('compares the current price with the one recorded 24 hours before its own time', async () => {
    const fetchMock = stubPrices(answer(CAPTURED_HISTORICAL_PRICE));
    const change = await service().getPriceChangePercentage(btcAsset, '1d');
    // (47 461 - 47 714) / 47 714 * 100
    expect(change).toBeCloseTo(((47_461 - 47_714) / 47_714) * 100, 10);
    expect(fetchMock.mock.calls.map(call => urlOf(call[0]))).toContain(
      'https://api.ordpool.space/api/v1/historical-price?currency=USD&timestamp=1796677204'
    );
  });

  it('rejects when the past price cannot be read, so the change shows as unknown', async () => {
    stubPrices(new Response('busy', { status: 503 }));
    await expect(service().getPriceChangePercentage(btcAsset, '1d')).rejects.toThrow(
      'ordpool historical price: HTTP 503'
    );
  });

  it('shares a price read up to ten minutes ago and starts no second request for it', async () => {
    const fetchMock = stubPrices(answer(CAPTURED_HISTORICAL_PRICE));
    await fetchOrdpoolPrices();
    vi.setSystemTime(Date.now() + 9 * 60_000);
    await service().getPriceChangePercentage(btcAsset, '1d');
    expect(fetchMock.mock.calls.map(call => new URL(urlOf(call[0])).pathname).sort()).toEqual([
      '/api/v1/historical-price',
      '/api/v1/prices',
    ]);
  });

  it('asks ordpool and no other host for the BTC change', async () => {
    const fetchMock = stubPrices(answer(CAPTURED_HISTORICAL_PRICE));
    await service().getPriceChangePercentage(btcAsset, '1d');
    expect(fetchMock.mock.calls.map(call => new URL(urlOf(call[0])).host)).toEqual([
      'api.ordpool.space',
      'api.ordpool.space',
    ]);
  });

  // The backend answers the last price at or before the time asked for; after
  // a gap in its stored prices that is days older.
  it('rejects a day-before price from a gap in the stored prices', async () => {
    stubPrices(answer('{"prices":[{"time":1796590800,"USD":47000}],"exchangeRates":{}}'));
    await expect(service().getPriceChangePercentage(btcAsset, '1d')).rejects.toThrow('not a day');
  });

  it.each([
    ['BTC over another period', btcAsset, '1w', 'USD', 'No price change for BTC over 1w'],
    ['BTC in another quote currency', btcAsset, '1d', 'EUR', 'No price change for BTC over 1d'],
    ['STX', stxAsset, '1d', 'USD', 'No price change for STX over 1d'],
  ] as const)(
    'rejects for %s and asks no host',
    async (_case, asset, period, quoteCurrency, message) => {
      const fetchMock = stubPrices(answer(CAPTURED_HISTORICAL_PRICE));
      await expect(service(quoteCurrency).getPriceChangePercentage(asset, period)).rejects.toThrow(
        message
      );
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('rejects for a SIP-10 token and asks no host', async () => {
    const fetchMock = stubPrices(answer(CAPTURED_HISTORICAL_PRICE));
    const token: Sip10Asset = {
      ...stxAsset,
      protocol: 'sip10',
      name: 'Some token',
      canTransfer: true,
      assetId: 'SP123.some-token::some',
      contractId: 'SP123.some-token',
      imageCanonicalUri: '',
      symbol: 'SOME',
    };
    await expect(service().getPriceChangePercentage(token, '1d')).rejects.toThrow(
      'No price change for SOME over 1d'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('getPriceHistory has no source for any asset: it rejects and asks no host', async () => {
    const fetchMock = stubPrices(answer(CAPTURED_HISTORICAL_PRICE));
    await expect(service().getPriceHistory(btcAsset, '1w')).rejects.toThrow(
      'No price history for BTC over 1w'
    );
    await expect(service().getPriceHistory(stxAsset, '1d')).rejects.toThrow(
      'No price history for STX over 1d'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
