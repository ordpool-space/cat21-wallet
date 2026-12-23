// @vitest-environment jsdom
import type { ReactNode } from 'react';

import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  assetDetails,
  cleanScan,
  coin,
  hasAssets,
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
  classify: vi.fn<(outpoint: string, indexes: unknown) => Promise<unknown>>(),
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
    expect(mocks.classify).toHaveBeenCalledWith(coinOutpoint(clean), {
      ordApiUrl: 'https://ord.ordpool.space',
      cat21OrdApiUrl: 'https://ord.cat21.space',
      contentScan: { network: 'regtest', rarePalindromes: 'off' },
    });
  });

  it('counts a scan without an answer after 60 seconds as failed, and not earlier', async () => {
    vi.useFakeTimers();
    mocks.classify.mockImplementation(outpoint =>
      outpoint === coinOutpoint(flaky) ? new Promise(() => undefined) : Promise.resolve(cleanScan)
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

  it('reads again: the coin set, and the content of the coins not known yet only', async () => {
    const unnamed = coin('4', paymentAddress, 40_000);
    mocks.coinSet = [clean, flaky, unnamed];
    let flakyAnswer = Promise.withResolvers<unknown>();
    flakyAnswer.reject(new Error('ord has not indexed it'));
    let unnamedAnswer: unknown = 'has-assets';
    mocks.classify.mockImplementation(outpoint => {
      if (outpoint === coinOutpoint(flaky)) return flakyAnswer.promise;
      return Promise.resolve(outpoint === coinOutpoint(unnamed) ? unnamedAnswer : cleanScan);
    });
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    await waitFor(() => expect(result.current.keptOut.unknown).toHaveLength(2));
    const { unknown } = result.current.keptOut;

    // While the scan runs again the coin stays named with its reason; no button is on.
    flakyAnswer = Promise.withResolvers<unknown>();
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
