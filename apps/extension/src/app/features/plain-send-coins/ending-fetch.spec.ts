import { afterEach, describe, expect, it, vi } from 'vitest';

import { endingFetch } from './ending-fetch';

describe('endingFetch', () => {
  afterEach(() => vi.unstubAllGlobals());

  const url = 'https://ord.ordpool.space/output/00:0';

  it('hands the request on to the fetch of that moment and gives its answer back', async () => {
    const answer = new Response('{}');
    const inPlace = vi.fn(() => Promise.resolve(answer));
    vi.stubGlobal('fetch', inPlace);
    const init = { headers: { Accept: 'application/json' }, signal: new AbortController().signal };
    expect(await endingFetch(url, init)).toBe(answer);
    expect(await endingFetch(url)).toBe(answer);
    expect(inPlace.mock.calls).toEqual([
      [url, init],
      [url, undefined],
    ]);
  });

  it('gives a failed request back as it failed', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    const { signal } = new AbortController();
    await expect(endingFetch(url, { signal })).rejects.toThrow('Failed to fetch');
  });

  it('ends with its signal, also when the request underneath never ends', async () => {
    const inPlace = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', inPlace);
    const caller = new AbortController();
    const asked = endingFetch(url, { signal: caller.signal });
    caller.abort(new Error('given up'));
    await expect(asked).rejects.toThrow('given up');
    await expect(endingFetch(url, { signal: caller.signal })).rejects.toThrow('given up');
    expect(inPlace).toHaveBeenCalledTimes(1);
  });
});
