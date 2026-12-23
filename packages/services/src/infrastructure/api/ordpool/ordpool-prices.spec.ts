import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchOrdpoolPrices, resetOrdpoolPricesCache } from './ordpool-prices';

// A real answer of https://api.ordpool.space/api/v1/prices, captured
// 2026-11-28T15:38:39Z with curl.
const CAPTURED_PRICES =
  '{"time":1795878000,"USD":59273,"EUR":54255,"GBP":45345,"CAD":84461,"CHF":49623,"AUD":89221,"JPY":9461860}';

// The clock stands at the time of the capture, so the price is current.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-28T15:38:39Z') });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetOrdpoolPricesCache();
});

describe('fetchOrdpoolPrices', () => {
  it('asks ordpool’s API and reads the USD price from its answer', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(CAPTURED_PRICES, {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const prices = await fetchOrdpoolPrices();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.ordpool.space/api/v1/prices');
    expect(prices.USD).toBe(59273);
  });

  it('rejects an error answer, so no price is shown', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('busy', { status: 503 }))
    );
    await expect(fetchOrdpoolPrices()).rejects.toThrow('ordpool prices: HTTP 503');
  });

  it('rejects an answer without a USD price', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('{"time":1795878000}', { status: 200 }))
    );
    await expect(fetchOrdpoolPrices()).rejects.toThrow();
  });
});

describe('fetchOrdpoolPrices: one request per minute', () => {
  function stubAnswers() {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(new Response(CAPTURED_PRICES, { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('answers many callers with one request', async () => {
    const fetchMock = stubAnswers();
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => fetchOrdpoolPrices()));
    expect(answers.map(prices => prices.USD)).toEqual([59273, 59273, 59273, 59273, 59273]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks again once the minute is over', async () => {
    const fetchMock = stubAnswers();
    await fetchOrdpoolPrices();
    vi.setSystemTime(Date.now() + 59_999);
    await fetchOrdpoolPrices();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 1);
    await fetchOrdpoolPrices();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps no failed answer: the next call asks again', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response(CAPTURED_PRICES, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchOrdpoolPrices()).rejects.toThrow('ordpool prices: HTTP 503');
    expect((await fetchOrdpoolPrices()).USD).toBe(59273);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('fetchOrdpoolPrices: the age of an answer', () => {
  function stubAnswers() {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(new Response(CAPTURED_PRICES, { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('takes a price of three hours ago, and none older', async () => {
    stubAnswers();
    vi.setSystemTime(new Date('2026-11-28T18:00:00Z'));
    expect((await fetchOrdpoolPrices()).USD).toBe(59273);
    // The shared answer is checked again when it is handed out.
    vi.setSystemTime(new Date('2026-11-28T18:00:01Z'));
    await expect(fetchOrdpoolPrices()).rejects.toThrow(
      'ordpool prices: the price is older than 3 hours'
    );
  });

  it('a caller that takes an older answer starts no request', async () => {
    const fetchMock = stubAnswers();
    await fetchOrdpoolPrices();
    vi.setSystemTime(Date.now() + 9 * 60_000);
    await fetchOrdpoolPrices(10 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await fetchOrdpoolPrices();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('fetchOrdpoolPrices: the time limit', () => {
  it('ends a request that does not answer, and the next call asks again', async () => {
    // The timers too, not only the date.
    vi.useRealTimers();
    vi.useFakeTimers({ now: new Date('2026-11-28T15:38:39Z') });
    const fetchMock = vi.fn<typeof fetch>().mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    fetchMock.mockResolvedValueOnce(new Response(CAPTURED_PRICES, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const settled = vi.fn();
    const first = fetchOrdpoolPrices().catch(settled);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await first;
    expect(settled).toHaveBeenCalledWith(new Error('aborted'));
    expect((await fetchOrdpoolPrices()).USD).toBe(59273);
  });
});
