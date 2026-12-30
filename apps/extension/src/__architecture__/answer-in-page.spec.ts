import type { BrowserContext, Route } from '@playwright/test';
import { answerExactly } from '@tests/fixtures/answer-in-page';
import { installLiveNetStubs } from '@tests/fixtures/live-net-stubs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { requireServerFor } from '@leather.io/models';

import { preciseFeesUrl } from '../../../../packages/services/src/infrastructure/api/ordpool/precise-fee-rates';

/**
 * The guard of the browser tests as the network of a page: it hears of every
 * read that leaves the page and has no captured answer.
 */
async function guardedNetwork() {
  const unstubbed: string[] = [];
  const guards: { matches(url: URL): boolean; handler(route: Route): Promise<void> }[] = [];
  const context: BrowserContext = Object.create({
    route(matches: (url: URL) => boolean, handler: (route: Route) => Promise<void>) {
      guards.push({ matches, handler });
      return Promise.resolve();
    },
  });
  await installLiveNetStubs(
    context,
    key => unstubbed.push(key),
    () => undefined
  );
  const network = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { method, url } = new Request(input, init);
    const guard = guards.find(({ matches }) => matches(new URL(url)));
    if (!guard) throw new Error(`${url} is not guarded`);
    const route: Route = Object.create({
      request: () => ({ method: () => method, url: () => url }),
      abort: () => Promise.resolve(),
    });
    await guard.handler(route);
    throw new TypeError('Failed to fetch');
  });
  return { network, unstubbed };
}

describe("the answer to the read of a testnet's fee rates", () => {
  const url = preciseFeesUrl(requireServerFor('bitcoin-api', 'testnet3'));
  const init = { headers: { Accept: 'application/json' } };
  const report = vi.fn();
  let guard: Awaited<ReturnType<typeof guardedNetwork>>;

  beforeEach(async () => {
    report.mockClear();
    guard = await guardedNetwork();
    vi.stubGlobal('fetch', guard.network);
    vi.stubGlobal('report', report);
    return () => vi.unstubAllGlobals();
  });

  function answer() {
    answerExactly({ url, json: { fastestFee: 2 }, reportTo: 'report' });
  }

  it('is given in the page, and told', async () => {
    answer();
    const response = await fetch(url, init);
    expect(await response.json()).toEqual({ fastestFee: 2 });
    expect(report).toHaveBeenCalledOnce();
    expect(guard.network).not.toHaveBeenCalled();
  });

  it('is needed: without it the guard refuses the read', async () => {
    await expect(fetch(url, init)).rejects.toThrow('Failed to fetch');
    expect(guard.unstubbed).toEqual([`GET ${new URL(url).host} /testnet`]);
  });

  it.each<[string, RequestInfo | URL, RequestInit]>([
    ['another test network', url.replace('/testnet/', '/testnet4/'), init],
    ['the main network', url.replace('/testnet/', '/'), init],
    ['a query', `${url}?now`, init],
    ['a fragment', `${url}#now`, init],
    ['a slash at the end', `${url}/`, init],
    ['a longer path', `${url}/now`, init],
    ['a shorter path', url.replace('/precise', ''), init],
    ['another host', url.replace('https://', 'https://www.'), init],
    ['another scheme', url.replace('https://', 'http://'), init],
    ['the same address as a URL', new URL(url), init],
    ['the same address as a request', new Request(url), init],
    ['another method', url, { method: 'POST', body: '{}' }],
    ['the head only', url, { method: 'HEAD' }],
  ])('is not given for %s, which the guard refuses', async (_, input, other) => {
    answer();
    await expect(fetch(input, other)).rejects.toThrow('Failed to fetch');
    expect(guard.network.mock.calls).toEqual([[input, other]]);
    expect(guard.unstubbed).toHaveLength(1);
    expect(report).not.toHaveBeenCalled();
  });
});
