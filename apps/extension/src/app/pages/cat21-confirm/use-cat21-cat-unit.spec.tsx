// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { type CatUtxoContent, parseCatId } from 'ordpool-sdk/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { readAgainInterval } from '@app/common/hooks/use-read-again-while-held';

import type { DeclaredCat21Intent } from './declared-cat21-intent';
import { useCat21CatUnit } from './use-cat21-cat-unit';

const catId = parseCatId('01'.repeat(32));
const cat = { txid: 'fe'.repeat(32), vout: 0, value: 546, scriptPubKey: new Uint8Array(34) };

const transfer: DeclaredCat21Intent = {
  kind: 'transfer',
  intent: { catId, recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', feeRate: 5 },
};

function content(assets: CatUtxoContent['assets'], runeNames: string[] = []): CatUtxoContent {
  return { indexed: true, assets, runeNames, runeBalances: null };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function openDialog(read: () => Promise<CatUtxoContent>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const inspectCatUtxo = vi.fn(read);
  const deps = { resolveCatUtxo: () => cat, catUtxoContent: { inspectCatUtxo } };
  const { result } = renderHook(() => useCat21CatUnit(transfer, deps, false, null, false), {
    wrapper,
  });
  return { result, inspectCatUtxo };
}

function pass(intervals: number) {
  return act(() => vi.advanceTimersByTimeAsync(intervals * readAgainInterval));
}

it('reads a cat coin again whose content could not be read, until there is an answer', async () => {
  let isDown = true;
  const satpoint = `${cat.txid}:0:0`;
  const { result, inspectCatUtxo } = openDialog(() =>
    isDown
      ? Promise.reject(new Error('HTTP 503'))
      : Promise.resolve(content([{ kind: 'cat', catId, number: 7, satpoint, sat: null }]))
  );
  await pass(0.1);
  expect(result.current).toMatchObject({ status: 'refused', reason: 'content-unknown' });
  isDown = false;
  await pass(1);
  expect(result.current.status).toBe('movable');
  await pass(3);
  expect(inspectCatUtxo).toHaveBeenCalledTimes(2);
});

it('does not read a cat coin again that is refused for what is on it', async () => {
  const { result, inspectCatUtxo } = openDialog(() => Promise.resolve(content([], ['DOG'])));
  await pass(3);
  expect(result.current.status).toBe('refused');
  expect(inspectCatUtxo).toHaveBeenCalledTimes(1);
});
