import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { btcAsset } from '@leather.io/constants';
import { createMarketData, createMarketPair, defaultNetworksKeyedById } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { LeatherApiClient } from '../infrastructure/api/leather/leather-api.client';
import { resetOrdpoolPricesCache } from '../infrastructure/api/ordpool/ordpool-prices';
import type { SettingsService } from '../infrastructure/settings/settings.service';
import { MarketDataService } from './market-data.service';
import { MarketHistoryService } from './market-history.service';

/* HACK -- Cat21: the BTC change over a day comes from ordpool's own prices:
   the current one against the one recorded at or before 24 hours ago, in
   USD. Prices are stubbed at `fetch`, their IO boundary, with real answers;
   Leather's client and the market data service are bare collaborators that
   this path does not call. */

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
  // Instances without their own collaborators; this path calls neither.
  const leatherApiClient: LeatherApiClient = Object.create(LeatherApiClient.prototype);
  const marketDataService: MarketDataService = Object.create(MarketDataService.prototype);
  return new MarketHistoryService(leatherApiClient, settings, marketDataService);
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
  resetOrdpoolPricesCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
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

  it('asks Leather for no BTC change', async () => {
    stubPrices(answer(CAPTURED_HISTORICAL_PRICE));
    const history = vi.spyOn(LeatherApiClient.prototype, 'fetchNativeTokenHistory');
    await service().getPriceChangePercentage(btcAsset, '1d');
    expect(history).not.toHaveBeenCalled();
  });

  // The backend answers the last price at or before the time asked for; after
  // a gap in its stored prices that is days older.
  it('rejects a day-before price from a gap in the stored prices', async () => {
    stubPrices(answer('{"prices":[{"time":1796590800,"USD":47000}],"exchangeRates":{}}'));
    await expect(service().getPriceChangePercentage(btcAsset, '1d')).rejects.toThrow('not a day');
  });

  it.todo(
    'STX, a SIP-10 token, another period or another quote currency has no price change: it rejects'
  );
  it.todo('getPriceHistory has no source for any asset: it rejects');

  it.each([
    ['another period', '1w', 'USD'],
    ['another quote currency', '1d', 'EUR'],
  ] as const)('asks Leather for %s', async (_case, period, quoteCurrency) => {
    stubPrices(answer(CAPTURED_HISTORICAL_PRICE));
    const history = vi
      .spyOn(LeatherApiClient.prototype, 'fetchNativeTokenHistory')
      .mockResolvedValue({ changePercentage: 3, snapshots: [] });
    vi.spyOn(MarketDataService.prototype, 'getUsdExchangeRate').mockResolvedValue(
      createMarketData(createMarketPair('EUR', 'USD'), createMoney(110, 'USD'))
    );
    expect(await service(quoteCurrency).getPriceChangePercentage(btcAsset, period)).toBe(3);
    expect(history).toHaveBeenCalledWith('BTC', period, { signal: undefined });
  });
});
