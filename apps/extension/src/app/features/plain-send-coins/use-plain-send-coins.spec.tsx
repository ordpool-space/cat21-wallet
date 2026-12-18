// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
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
}));

vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentNativeSegwitUtxos: () => ({
    coinState: { state: 'known' },
    utxos: { available: [clean, inscribed, flaky] },
    refetchUtxos: () => Promise.resolve(),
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

afterEach(() => mocks.classify.mockReset());

describe('usePlainSendCoins', () => {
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
    });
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
      { coin: flaky, reason: 'ord has not indexed it' },
    ]);

    flakyFails = false;
    act(() => result.current.retryScans());
    await waitFor(() => expect(result.current.keptOut.unknown).toEqual([]));
    expect(result.current.spendable).toEqual([clean, inscribed, flaky]);
  });
});
