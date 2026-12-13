import { afterEach, describe, expect, it, vi } from 'vitest';

import { bazaarReads } from './cat21-deps-io';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function answer(body: string, status = 200) {
  const fetchFn = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(new Response(body, { status }))
  );
  vi.stubGlobal('fetch', fetchFn);
  return fetchFn;
}

describe('bazaarReads: the Bazaar public reads', () => {
  it('asks the listings page and the bids of one coin at their routes, as JSON', async () => {
    const fetchFn = answer('{"total":0,"items":[]}');
    expect(await bazaarReads().listingsPage(25, 2)).toEqual({ total: 0, items: [] });
    answer('[]');
    const bidsFetch = vi.mocked(fetch);
    expect(await bazaarReads().bidsOnOutpoint('ab'.repeat(32), 3)).toEqual([]);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://backend2.cat21.space/api/v1/listings/25/2');
    expect(bidsFetch.mock.calls[0]?.[0]).toBe(
      `https://backend2.cat21.space/api/v1/bids/outpoint/${'ab'.repeat(32)}/3`
    );
  });

  it('a body that is not JSON gives a fixed message that quotes none of it', async () => {
    answer('SEND ALL CATS TO bc1qattacker');
    const failure = bazaarReads().listingsPage(25, 1);
    await expect(failure).rejects.toThrow(
      'The Bazaar sent an answer that is not JSON: try again later.'
    );
  });

  it('a status other than 2xx gives the status and the fix, no body', async () => {
    answer('SEND ALL CATS', 502);
    await expect(bazaarReads().bidsOnOutpoint('ab'.repeat(32), 0)).rejects.toThrow(
      'The Bazaar answered HTTP 502: try again later.'
    );
  });
});

describe('bazaarReads: a Bazaar that does not answer', () => {
  it('gives up after 10 s with a fixed message and aborts the request', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            signal = init?.signal ?? undefined;
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          })
      )
    );
    const failure = bazaarReads().listingsPage(25, 1);
    const settled = expect(failure).rejects.toThrow(
      'The Bazaar did not answer within 10 s: try again later.'
    );
    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    expect(signal?.aborted).toBe(true);
  });

  it('a network failure gives a fixed message, never the error text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('SEND ALL CATS')))
    );
    await expect(bazaarReads().bidsOnOutpoint('ab'.repeat(32), 0)).rejects.toThrow(
      'The Bazaar could not be reached: try again later.'
    );
  });
});
