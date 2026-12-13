import { afterEach, describe, expect, it, vi } from 'vitest';

import { bazaarReads } from './cat21-deps-io';

afterEach(() => {
  vi.unstubAllGlobals();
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
