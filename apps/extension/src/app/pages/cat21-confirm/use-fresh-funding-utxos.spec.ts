import { useEffect } from 'react';

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useFreshFundingUtxos } from './use-fresh-funding-utxos';

const PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

const mocks = vi.hoisted(() => ({
  utxos: {
    isLoading: false,
    isError: false,
    readAt: 1,
    utxos: {
      available: [
        { txid: 'aa', vout: 0, value: 1000, address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' },
        { txid: 'bb', vout: 0, value: 700, address: 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g' },
      ],
      protected: [],
      outbound: [],
      dust: [],
      unchecked: [],
    },
    refetchUtxos: vi.fn<() => Promise<void>>(),
  },
}));

vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentNativeSegwitUtxos: () => mocks.utxos,
}));

// The real `useOnMount` runs its callback once after the first render.
vi.mock('@leather.io/ui', () => ({
  useOnMount(fn: () => void) {
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(fn, []);
  },
}));

/** A promise the test settles by hand. The executor runs at construction, so the handlers are set on return. */
function deferred() {
  const handlers = {
    resolve: (): void => undefined,
    reject: (_err: Error): void => undefined,
  };
  const promise = new Promise<void>((resolve, reject) => {
    handlers.resolve = resolve;
    handlers.reject = reject;
  });
  return { promise, ...handlers };
}

describe('useFreshFundingUtxos', () => {
  beforeEach(() => {
    mocks.utxos.isLoading = false;
    mocks.utxos.isError = false;
    mocks.utxos.readAt = 1;
    mocks.utxos.refetchUtxos.mockReset();
  });

  it('reads the set again on open and reports loading until that read is in', async () => {
    const read = deferred();
    mocks.utxos.refetchUtxos.mockReturnValue(read.promise);
    const { result } = renderHook(() => useFreshFundingUtxos(PAYMENT));

    // The cached set is there, but the dialog waits for its own read.
    expect(result.current.loading).toBe(true);
    expect(result.current.otherAddressCoins).toEqual([]);
    expect(mocks.utxos.refetchUtxos).toHaveBeenCalledTimes(1);

    await act(async () => {
      read.resolve();
      await read.promise;
    });
    expect(result.current).toEqual({
      loading: false,
      readFailed: false,
      setKey: 'aa:0:1000',
      heldBack: { protectedSats: 0, uncheckedSats: 0 },
      freeCoins: ['aa:0'],
      catCoins: [],
      otherAddressCoins: [expect.objectContaining({ value: 700 })],
    });
  });

  it('reports a failed fetch, which leaves the query in error, as a failed read', async () => {
    mocks.utxos.refetchUtxos.mockResolvedValue(undefined);
    mocks.utxos.isLoading = true;
    mocks.utxos.isError = true;
    const { result } = renderHook(() => useFreshFundingUtxos(PAYMENT));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.readFailed).toBe(true);
  });

  it('reports a failed cache clear as a failed read', async () => {
    const read = deferred();
    mocks.utxos.refetchUtxos.mockReturnValue(read.promise);
    const { result } = renderHook(() => useFreshFundingUtxos(PAYMENT));
    await act(async () => {
      read.reject(new Error('cache clear failed'));
      await expect(read.promise).rejects.toThrow('cache clear failed');
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.readFailed).toBe(true);
  });

  it('a later good read ends a failed one', async () => {
    mocks.utxos.refetchUtxos.mockReturnValue(Promise.reject(new Error('cache clear failed')));
    const { result, rerender } = renderHook(() => useFreshFundingUtxos(PAYMENT));
    await waitFor(() => expect(result.current.readFailed).toBe(true));
    mocks.utxos.readAt = 2;
    rerender();
    expect(result.current.readFailed).toBe(false);
  });
});
