import { QueryClient, dehydrate } from '@tanstack/react-query';
import { pinoOfTheBrowser, storedLines } from '@tests/unit/stored-log';
import superjson from 'superjson';
import { z } from 'zod';

vi.mock('@shared/environment', async importOriginal => ({
  ...(await importOriginal<object>()),
  IS_TEST_ENV: false,
}));

// Every test loads the modules anew, which takes its time on a slow machine.
vi.setConfig({ testTimeout: 30_000 });

const CACHE_KEY = 'REACT_QUERY_OFFLINE_CACHE';
const RECIPIENT = 'the address of the recipient';
const PRICE_KEY = ['ordpool-prices', 'USD'];
const keysThatStayOut = ['cat21-funding-held', 'cat21-accept-consent-request'];

const items = new Map<string, unknown>();
const removed = vi.fn();
const render = vi.fn();

/** What a wallet of `version` stored: the price, and one query under each head. */
function storeCache(version: string, heads: string[]) {
  const client = new QueryClient();
  client.setQueryData(PRICE_KEY, 100_000);
  for (const head of heads) client.setQueryData([head, { recipient: RECIPIENT }], true);
  const cache = { timestamp: Date.now(), buster: version, clientState: dehydrate(client) };
  items.set(CACHE_KEY, superjson.stringify(cache));
}

/** The start of the app in a page of its own; the query client of that page. */
async function start() {
  vi.resetModules();
  const { persistAndRenderApp, queryClient } = await import('./persistence');
  // The cache is stored only beside the wallet the window was opened with.
  const wallet = await import('@shared/storage/wallet-of-window');
  await wallet.openStoredWallet();
  wallet.endStart('loaded');
  persistAndRenderApp(render);
  return queryClient;
}

/** Lets the start or a change reach the storage, a write that waits its second included. */
async function untilStored() {
  await vi.advanceTimersByTimeAsync(2_000);
}

beforeEach(() => {
  // A write that is still due when a test ends stays out of the next one.
  vi.useFakeTimers();
  items.clear();
  removed.mockClear();
  render.mockClear();
  vi.stubGlobal('VERSION', '2');
  vi.stubGlobal('chrome', {
    ...globalThis.chrome,
    storage: {
      onChanged: { addListener: () => undefined },
      local: {
        get: (asked: string | string[]) =>
          Promise.resolve(Object.fromEntries([...items].filter(([key]) => asked.includes(key)))),
        set: (entries: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(entries)) items.set(key, value);
          return Promise.resolve();
        },
        remove: (keys: string[]) => {
          for (const key of keys) items.delete(key);
          removed(keys);
          return Promise.resolve();
        },
      },
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the query cache in the storage of the extension', () => {
  it('is restored at the start when the same version stored it', async () => {
    storeCache('2', []);
    const stored = items.get(CACHE_KEY);
    const queryClient = await start();
    await untilStored();
    expect(queryClient.getQueryData(PRICE_KEY)).toBe(100_000);
    expect(items.get(CACHE_KEY)).toBe(stored);
  });

  it('is restored with the answers of queries the wallet has no more', async () => {
    storeCache('2', ['btc-utxos', 'binance-market-data-BTC', 'coin-gecko-market-data-BTC']);
    const queryClient = await start();
    await untilStored();
    expect(render).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(PRICE_KEY)).toBe(100_000);
  });

  it('is removed at the start when another version stored it', async () => {
    storeCache('1', []);
    const queryClient = await start();
    await untilStored();
    expect(removed).toHaveBeenCalledWith([CACHE_KEY]);
    expect(items.size).toBe(0);
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
  });

  it.each(
    ['1', '2'].flatMap(version =>
      [...keysThatStayOut.map(head => [head]), keysThatStayOut].map(heads => ({ version, heads }))
    )
  )(
    'of version $version with $heads is gone after the start, before any query changes',
    async ({ version, heads }) => {
      storeCache(version, heads);
      expect(items.get(CACHE_KEY)).toContain(RECIPIENT);
      const queryClient = await start();
      await untilStored();
      expect(removed).toHaveBeenCalledWith([CACHE_KEY]);
      expect(items.size).toBe(0);
      expect(queryClient.getQueryCache().getAll()).toEqual([]);
    }
  );

  it.each([
    ['no JSON', '{"json":'],
    ['no queries', superjson.stringify({ timestamp: Date.now(), buster: '2', clientState: {} })],
    [
      'a query without a key',
      superjson.stringify({
        timestamp: Date.now(),
        buster: '2',
        clientState: { mutations: [], queries: [{ queryHash: RECIPIENT }] },
      }),
    ],
  ])(
    'is removed when it is damaged (%s), and the app starts and stores anew',
    async (_, damaged) => {
      items.set(CACHE_KEY, damaged);
      const queryClient = await start();
      expect(render).toHaveBeenCalledTimes(1);
      await untilStored();
      expect(removed).toHaveBeenCalledWith([CACHE_KEY]);
      expect(items.size).toBe(0);
      queryClient.setQueryData(PRICE_KEY, 90_000);
      await untilStored();
      expect(items.get(CACHE_KEY)).toContain('90000');
    }
  );

  it.each(keysThatStayOut)('takes in the price beside %s, and not that one', async head => {
    storeCache('2', []);
    const queryClient = await start();
    await untilStored();
    expect(queryClient.getQueryData(PRICE_KEY)).toBe(100_000);
    items.clear();
    queryClient.setQueryData([head, { recipient: RECIPIENT }], true);
    queryClient.setQueryData(PRICE_KEY, 90_000);
    await untilStored();
    expect(items.get(CACHE_KEY)).toContain('90000');
    expect(items.get(CACHE_KEY)).not.toContain(RECIPIENT);
  });
});

describe('an answer in a shape the wallet does not know', () => {
  it('leaves its query and what is wrong with it in the stored log, and no address', async () => {
    const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
    vi.doMock('pino', pinoOfTheBrowser);
    const queryClient = await start();
    vi.doUnmock('pino');
    const answer = z.record(z.string(), z.array(z.string()));
    const read = queryClient.fetchQuery({
      queryKey: ['http-cat21-ord-address-cat21s', 'https://ord.cat21.space', address],
      queryFn: () => answer.parse({ [address]: 51_000 }),
    });
    await expect(read).rejects.toMatchObject({ issues: [{ path: [address] }] });
    await untilStored();
    const kept = {
      query: 'http-cat21-ord-address-cat21s',
      error: 'ZodError',
      issues: ['invalid_type'],
    };
    expect(storedLines(items.get('logs'))).toEqual([['error', 'schema_fail', kept]]);
  });

  it('is told as it came, also by an error that has only the name of such an answer', async () => {
    vi.doMock('pino', pinoOfTheBrowser);
    const queryClient = await start();
    vi.doUnmock('pino');
    const unknown = Object.assign(new Error('Unknown shape'), { name: 'ZodError' });
    const read = queryClient.fetchQuery({
      queryKey: ['cat21-ord-cat'],
      queryFn: () => Promise.reject(unknown),
    });
    await expect(read).rejects.toBe(unknown);
    await untilStored();
    const kept = { query: 'cat21-ord-cat', error: 'ZodError' };
    expect(storedLines(items.get('logs'))).toEqual([['error', 'schema_fail', kept]]);
  });
});
