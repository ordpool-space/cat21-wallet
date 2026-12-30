import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchOrdpoolPrices, resetOrdpoolPricesCache } from './ordpool-prices';

// A real answer of https://api.ordpool.space/api/v1/prices, captured
// 2026-11-28T15:38:39Z with curl.
const CAPTURED_PRICES =
  '{"time":1795878000,"USD":59273,"EUR":54255,"GBP":45345,"CAD":84461,"CHF":49623,"AUD":89221,"JPY":9461860}';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-28T15:38:39Z') });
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

describe('fetchOrdpoolPrices: a price counts for three hours', () => {
  const takenAt = 1_795_878_000_000;
  const threeHours = 3 * 60 * 60 * 1000;

  function readAt(now: number) {
    vi.setSystemTime(now);
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(CAPTURED_PRICES)));
    return fetchOrdpoolPrices();
  }

  it.each([takenAt + threeHours, takenAt - threeHours])('gives it at %i', async now => {
    expect((await readAt(now)).USD).toBe(59273);
  });

  it.each([takenAt + threeHours + 1, takenAt - threeHours - 1])('rejects it at %i', async now => {
    await expect(readAt(now)).rejects.toThrow('not a current price, taken at 1795878000');
  });

  it('rejects the shared answer once it counts no more, within its minute', async () => {
    await readAt(takenAt + threeHours);
    vi.setSystemTime(takenAt + threeHours + 1);
    await expect(fetchOrdpoolPrices()).rejects.toThrow('not a current price');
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

  it('asks again after the clock was set back', async () => {
    const fetchMock = stubAnswers();
    await fetchOrdpoolPrices();
    vi.setSystemTime(Date.now() - 60_000);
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

  it('gives up on a server that never answers: the next call asks again', async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        (_, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('no answer')));
          })
      )
      .mockResolvedValueOnce(new Response(CAPTURED_PRICES, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const answers = Promise.allSettled([fetchOrdpoolPrices(), fetchOrdpoolPrices()]);
    expect(timeout.mock.calls).toEqual([[25_000]]);
    limit.abort();
    expect(await answers).toEqual([
      { status: 'rejected', reason: new Error('no answer') },
      { status: 'rejected', reason: new Error('no answer') },
    ]);
    expect((await fetchOrdpoolPrices()).USD).toBe(59273);
    timeout.mockRestore();
  });
});
