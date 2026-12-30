import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { fetchOrdpoolUsdPriceAt } from './ordpool-historical-price';

// A real answer of
// https://api.ordpool.space/api/v1/historical-price?currency=USD&timestamp=1796678616,
// captured 2026-12-08T21:23:36Z with curl.
const CAPTURED_HISTORICAL_PRICE =
  '{"prices":[{"time":1796677200,"USD":47714}],"exchangeRates":{"USDEUR":0.92,"USDGBP":0.77,"USDCAD":1.43,"USDCHF":0.86,"USDAUD":1.52,"USDJPY":161.27}}';

function jsonResponse(body: string): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchOrdpoolUsdPriceAt', () => {
  it('reads the USD price recorded at or before the time asked for', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(CAPTURED_HISTORICAL_PRICE));
    vi.stubGlobal('fetch', fetchMock);

    expect(await fetchOrdpoolUsdPriceAt(1796678616)).toEqual({ time: 1796677200, usd: 47714 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.ordpool.space/api/v1/historical-price?currency=USD&timestamp=1796678616'
    );
  });

  it('sends no identifier, only the request for the price', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(CAPTURED_HISTORICAL_PRICE));
    vi.stubGlobal('fetch', fetchMock);
    await fetchOrdpoolUsdPriceAt(1796678616);
    expect([...new Headers(fetchMock.mock.calls[0]?.[1]?.headers).keys()]).toEqual(['accept']);
  });

  it('rejects an error answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('busy', { status: 503 }))
    );
    await expect(fetchOrdpoolUsdPriceAt(1796678616)).rejects.toThrow(
      'ordpool historical price: HTTP 503'
    );
  });

  it.each([
    // The backend answers an empty list when it has no price that old.
    ['no recorded price', '{"prices":[],"exchangeRates":{}}'],
    // The backend's query lets a price of 0 through (`USD >= 0`).
    ['a price of 0', '{"prices":[{"time":1796677200,"USD":0}],"exchangeRates":{}}'],
    ['a price as text', '{"prices":[{"time":1796677200,"USD":"47714"}],"exchangeRates":{}}'],
  ])('rejects an answer with %s as not a price', async (_case, body) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(body)));
    await expect(fetchOrdpoolUsdPriceAt(1796678616)).rejects.toThrow(ZodError);
  });
});
