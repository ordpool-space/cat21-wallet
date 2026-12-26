// @vitest-environment jsdom
import type { ReactNode } from 'react';

import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { ordOutputFetch } from '@tests/unit/ord-output-fetch';
import type { UtxoClassification } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { classifyOutpointAt } from './classify-coin';
import {
  assetDetails,
  cleanScan,
  coin,
  hasAssets,
  ordAnswers,
  paymentAddress,
} from './plain-send-coins.fixtures';
import { coinOutpoint } from './plain-send-coins.model';
import { usePlainSendCoins } from './use-plain-send-coins';

/**
 * The hook runs one scan per payment coin against the network's indexes and
 * caches it per outpoint. The coin set read and the scan are mocked at their
 * IO boundary.
 */

const clean = coin('1', paymentAddress, 10_000);
const inscribed = coin('2', paymentAddress, 20_000);
const flaky = coin('3', paymentAddress, 30_000);

const mocks = vi.hoisted(() => ({
  classify: vi.fn<typeof classifyOutpointAt>(),
  coinSet: null as unknown[] | null,
  readCoins: vi.fn(() => Promise.resolve()),
}));

vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentNativeSegwitUtxos: () => ({
    coinState: { state: 'known' },
    utxos: { available: mocks.coinSet ?? [clean, inscribed, flaky], unchecked: [] },
    refetchUtxos: () => Promise.resolve(),
    readAgain: mocks.readCoins,
  }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'regtest' } } }),
}));
vi.mock('./classify-coin', () => ({ classifyOutpointAt: mocks.classify }));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => {
  mocks.classify.mockReset();
  mocks.coinSet = null;
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A query client the test can ask whether anything is still fetching. */
function clientAndWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return { client, Wrapper };
}

function scansOf(target: typeof clean) {
  return mocks.classify.mock.calls.filter(([outpoint]) => outpoint === coinOutpoint(target)).length;
}

/** The real scan, with a line of its own for each test. */
async function realScan() {
  vi.resetModules();
  const real = await vi.importActual<typeof import('./classify-coin')>('./classify-coin');
  return real.classifyOutpointAt;
}

/** A part of the screen that mounts only while another reads the coins. */
function PartThatMounts() {
  usePlainSendCoins();
  return null;
}
function Screen({ withPart }: { withPart: boolean }) {
  usePlainSendCoins();
  return withPart ? <PartThatMounts /> : null;
}

describe('usePlainSendCoins', () => {
  it('scans a coin whose scan failed once, not again each time a part of the screen mounts', async () => {
    mocks.classify.mockImplementation(outpoint =>
      outpoint === coinOutpoint(flaky)
        ? Promise.reject(new Error('ord answered HTTP 503'))
        : Promise.resolve(cleanScan)
    );
    const { client, Wrapper } = clientAndWrapper();
    const { rerender } = render(<Screen withPart={false} />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .getAll()
          .some(query => query.state.status === 'error')
      ).toBe(true)
    );
    rerender(<Screen withPart />);
    rerender(<Screen withPart={false} />);
    rerender(<Screen withPart />);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(scansOf(flaky)).toBe(1);
  });

  it('scans each coin at most once until Retry or a change in the coin set', async () => {
    // Window focus, a reconnect, re-renders and remounts are no reason to scan
    // again: each scan is a request to the content indexes, and an automatic
    // trigger repeated across wallets becomes a burst.
    mocks.coinSet = [clean, flaky];
    mocks.classify.mockImplementation(outpoint =>
      outpoint === coinOutpoint(flaky)
        ? Promise.reject(new Error('ord answered HTTP 503'))
        : Promise.resolve(cleanScan)
    );
    const { client, Wrapper } = clientAndWrapper();
    const { result, rerender } = renderHook(() => usePlainSendCoins(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    rerender();
    rerender();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(scansOf(clean)).toBe(1);
    expect(scansOf(flaky)).toBe(1);

    act(() => result.current.retryScans());
    await waitFor(() => expect(scansOf(flaky)).toBe(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(scansOf(clean)).toBe(1);

    mocks.coinSet = [clean, flaky, inscribed];
    rerender();
    await waitFor(() => expect(scansOf(inscribed)).toBe(1));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(scansOf(clean)).toBe(1);
    expect(scansOf(flaky)).toBe(2);
  });

  it('scans each payment coin against the network’s indexes (regtest has them)', async () => {
    mocks.classify.mockImplementation(outpoint =>
      Promise.resolve(
        outpoint === coinOutpoint(inscribed) ? hasAssets(assetDetails.inscription) : cleanScan
      )
    );
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    expect(result.current.status).toBe('checking');
    expect(result.current.spendable).toEqual([]);
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.spendable).toEqual([clean, flaky]);
    expect(result.current.keptOut.assets.map(a => a.coin)).toEqual([inscribed]);
    expect(mocks.classify).toHaveBeenCalledWith(
      coinOutpoint(clean),
      {
        ordApiUrl: 'https://ord.ordpool.space',
        cat21OrdApiUrl: 'https://ord.cat21.space',
        contentScan: { network: 'regtest', rarePalindromes: 'off' },
      },
      { signal: expect.any(AbortSignal) }
    );
  });

  it('counts a scan without an answer after 60 seconds as failed, and not earlier', async () => {
    vi.useFakeTimers();
    // The time limit is the scan's own, so the coin without an answer runs the
    // real one over an index that never answers.
    const classifyOutpointAt = await realScan();
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    mocks.classify.mockImplementation((outpoint, indexes, options) =>
      outpoint === coinOutpoint(flaky)
        ? classifyOutpointAt(outpoint, indexes, options)
        : Promise.resolve(cleanScan)
    );
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    await act(() => vi.advanceTimersByTimeAsync(59_900));
    expect(result.current.status).toBe('checking');
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(result.current.status).toBe('ready');
    expect(result.current.keptOut.unknown).toEqual([
      {
        coin: flaky,
        reason: 'The content index did not answer in time.',
        pick: { bucket: 'failed' },
      },
    ]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a coin that waits for its turn is being checked, however long the coins before it take', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });
    const classifyOutpointAt = await realScan();
    // The first coin has its answer after 10 seconds, so the index is not silent
    // for the four beside it. The coin in its place is silent too.
    const [answered, ...silent] = [...'123456'].map(digit => coin(digit, paymentAddress, 10_000));
    const waiting = coin('7', paymentAddress, 10_000);
    const answers = ordOutputFetch({ [coinOutpoint(answered)]: ordAnswers.palindromeRegtest });
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.endsWith(coinOutpoint(answered))) return new Promise(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 10_000));
      return answers(url);
    });
    mocks.classify.mockImplementation(classifyOutpointAt);
    mocks.coinSet = [answered, ...silent, waiting];
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    function failed() {
      return result.current.keptOut.unknown.map(kept => kept.coin);
    }

    await act(() => vi.advanceTimersByTimeAsync(60_100));
    expect(result.current.status).toBe('checking');
    expect(failed()).toEqual(silent.slice(0, 4));
    // Its own 60 seconds run from the moment its check starts.
    await act(() => vi.advanceTimersByTimeAsync(59_700));
    expect(result.current.status).toBe('checking');
    expect(failed()).toEqual(silent);
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(result.current.status).toBe('ready');
    expect(failed()).toEqual([...silent, waiting]);
  });

  it('with a silent index no coin is spendable after 70 seconds, and Retry checks them afresh', async () => {
    vi.useFakeTimers();
    const classifyOutpointAt = await realScan();
    mocks.classify.mockImplementation(classifyOutpointAt);
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const coins = [...'123456789abcdef'].map(digit => coin(digit, paymentAddress, 10_000));
    mocks.coinSet = coins;
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    await act(() => vi.advanceTimersByTimeAsync(69_900));
    expect(result.current.status).toBe('checking');
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(result.current.status).toBe('ready');
    expect(result.current.spendable).toEqual([]);
    expect(result.current.keptOut.unknown).toEqual(
      coins.map(unchecked => ({
        coin: unchecked,
        reason: 'The content index did not answer in time.',
        pick: { bucket: 'failed' },
      }))
    );

    vi.stubGlobal(
      'fetch',
      ordOutputFetch(
        Object.fromEntries(coins.map(each => [coinOutpoint(each), ordAnswers.palindromeRegtest]))
      )
    );
    act(() => result.current.retryScans());
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current.keptOut.unknown).toEqual([]);
    expect(result.current.spendable).toEqual(coins);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['retryScans', 'readAgain'] as const)(
    'twelve coins hang in front of ten good ones: %s makes the good ones spendable',
    async again => {
      vi.useFakeTimers();
      mocks.classify.mockImplementation(await realScan());
      const coins = Array.from({ length: 22 }, (_, position) => {
        const [digit] = position.toString(22);
        return { ...coin('0', paymentAddress, 10_000), txid: digit.padStart(64, '0') };
      });
      const good = coins.slice(12);
      const answers = ordOutputFetch(
        Object.fromEntries(good.map(each => [coinOutpoint(each), ordAnswers.palindromeRegtest]))
      );
      vi.stubGlobal('fetch', (url: string) =>
        good.some(each => url.endsWith(coinOutpoint(each)))
          ? answers(url)
          : new Promise(() => undefined)
      );
      mocks.coinSet = coins;
      const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(75_000));
      expect(result.current.spendable).toEqual([]);
      act(() => void result.current[again]());
      await act(() => vi.advanceTimersByTimeAsync(200_000));
      expect(result.current.spendable).toEqual(good);
      expect(result.current.keptOut.unknown.map(({ reason }) => reason)).toEqual(
        coins.slice(0, 12).map(() => 'The content index did not answer in time.')
      );
    }
  );

  it('a coin that hung and then answers with a cat is kept out as a cat', async () => {
    vi.useFakeTimers();
    mocks.classify.mockImplementation(await realScan());
    mocks.coinSet = [clean];
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    await act(() => vi.advanceTimersByTimeAsync(60_100));
    expect(result.current.keptOut.unknown).toHaveLength(1);

    const { ord, cat21Ord } = ordAnswers.palindromeRegtest;
    const cat = 'c'.repeat(64);
    const cats = [`${cat}i0`];
    vi.stubGlobal(
      'fetch',
      ordOutputFetch({ [coinOutpoint(clean)]: { ord, cat21Ord: { ...cat21Ord, cats } } })
    );
    act(() => result.current.retryScans());
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current.spendable).toEqual([]);
    expect(result.current.keptOut.unknown).toEqual([]);
    expect(result.current.keptOut.assets).toMatchObject([
      { coin: clean, assets: { cats: [{ catId: cat }] } },
    ]);
  });

  it('coins that wait for their check are not checked once the send is left or the coins are others', async () => {
    const classifyOutpointAt = await realScan();
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url.slice(url.lastIndexOf('/') + 1));
      return new Promise(() => undefined);
    });
    mocks.classify.mockImplementation(classifyOutpointAt);
    const ofTheFirst = [...'123456789'].map(digit => coin(digit, paymentAddress, 10_000));
    const ofTheSecond = [...'abc'].map(digit => coin(digit, paymentAddress, 10_000));
    mocks.coinSet = ofTheFirst;
    const { result, rerender, unmount } = renderHook(() => usePlainSendCoins(), { wrapper });
    expect(result.current.status).toBe('checking');
    const started = ofTheFirst.slice(0, 5).map(coinOutpoint);
    await waitFor(() => expect([...new Set(asked)]).toEqual(started));

    // Another account: only its coins are asked for from here on.
    mocks.coinSet = ofTheSecond;
    rerender();
    await waitFor(() =>
      expect([...new Set(asked)]).toEqual([...started, ...ofTheSecond.map(coinOutpoint)])
    );

    // Nine more, then the send is left: the four in line are never asked for.
    asked.length = 0;
    mocks.coinSet = ofTheFirst;
    rerender();
    await waitFor(() => expect([...new Set(asked)]).toEqual(started));
    unmount();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect([...new Set(asked)]).toEqual(started);
    vi.unstubAllGlobals();
  });

  it('keeps a coin whose scan failed out until Retry scans it clean', async () => {
    let flakyFails = true;
    mocks.classify.mockImplementation(outpoint => {
      if (outpoint === coinOutpoint(flaky) && flakyFails) {
        return Promise.reject(new Error('ord has not indexed it'));
      }
      return Promise.resolve(cleanScan);
    });
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.spendable).toEqual([clean, inscribed]);
    expect(result.current.keptOut.unknown).toEqual([
      { coin: flaky, reason: 'ord has not indexed it', pick: { bucket: 'failed' } },
    ]);

    flakyFails = false;
    act(() => result.current.retryScans());
    await waitFor(() => expect(result.current.keptOut.unknown).toEqual([]));
    expect(result.current.spendable).toEqual([clean, inscribed, flaky]);
  });

  it('scans a coin that was read in part again on Retry, and no coin that is known', async () => {
    const partly = { ...assetDetails.inscription, incomplete: true };
    mocks.classify.mockImplementation(outpoint =>
      Promise.resolve(outpoint === coinOutpoint(inscribed) ? hasAssets(partly) : cleanScan)
    );
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.keptOut.assets).toEqual([{ coin: inscribed, assets: partly }]);

    mocks.classify.mockResolvedValue(hasAssets(assetDetails.inscription));
    act(() => result.current.retryScans());
    // It pays for nothing meanwhile either.
    expect(result.current.spendable).toEqual([clean, flaky]);
    await waitFor(() =>
      expect(result.current.keptOut.assets).toEqual([
        { coin: inscribed, assets: assetDetails.inscription },
      ])
    );
    expect([clean, inscribed, flaky].map(scansOf)).toEqual([1, 2, 1]);
  });

  it('reads again: the coin set, and the content of the coins not known yet only', async () => {
    const unnamed = coin('4', paymentAddress, 40_000);
    mocks.coinSet = [clean, flaky, unnamed];
    let flakyAnswer = Promise.withResolvers<UtxoClassification>();
    flakyAnswer.reject(new Error('ord has not indexed it'));
    let unnamedAnswer: UtxoClassification = 'has-assets';
    mocks.classify.mockImplementation(outpoint => {
      if (outpoint === coinOutpoint(flaky)) return flakyAnswer.promise;
      return Promise.resolve(outpoint === coinOutpoint(unnamed) ? unnamedAnswer : cleanScan);
    });
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    await waitFor(() => expect(result.current.keptOut.unknown).toHaveLength(2));
    const { unknown } = result.current.keptOut;

    // While the scan runs again the coin stays named with its reason; no button is on.
    flakyAnswer = Promise.withResolvers<UtxoClassification>();
    unnamedAnswer = cleanScan;
    mocks.readCoins.mockClear();
    act(() => void result.current.readAgain());
    await waitFor(() => expect(result.current.isReadAgain).toBe(true));
    expect(result.current.status).toBe('checking');
    expect(result.current.keptOut.unknown).toContainEqual(unknown[0]);

    act(() => flakyAnswer.resolve(cleanScan));
    await waitFor(() => expect(result.current.spendable).toEqual([clean, flaky, unnamed]));
    expect(mocks.readCoins).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ status: 'ready', isReadAgain: false });
    expect([clean, flaky, unnamed].map(scansOf)).toEqual([1, 2, 2]);
  });
});
