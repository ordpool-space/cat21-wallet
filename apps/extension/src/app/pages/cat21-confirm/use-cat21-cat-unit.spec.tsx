// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { type CatUtxoContent, OUTPOINT_SPENT_SENTENCES, parseCatId } from 'ordpool-sdk/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { readAgainInterval } from '@app/common/hooks/use-read-again-while-held';
import type { TradeNames } from '@app/features/cat21-confirmation/cat21-cat-unit.model';

import type { DeclaredCat21Intent } from './declared-cat21-intent';
import { useCat21CatUnit } from './use-cat21-cat-unit';

const catId = parseCatId('01'.repeat(32));
const cat = { txid: 'fe'.repeat(32), vout: 0, value: 546, scriptPubKey: new Uint8Array(34) };

const transfer: DeclaredCat21Intent = {
  kind: 'transfer',
  intent: { catId, recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', feeRate: 5 },
};

function content(assets: CatUtxoContent['assets'], runeNames: string[] = []): CatUtxoContent {
  return {
    indexed: true,
    spent: false,
    assets,
    runeNames,
    runeBalances: null,
    rareSats: [],
    moreRareSats: false,
  };
}

const outpoint = `${cat.txid}:${cat.vout}`;
const names = { catIds: [catId], inscriptionIds: [] };
const accept: DeclaredCat21Intent = {
  kind: 'accept_bid',
  intent: {
    bidPsbt: 'aabbcc',
    expectedCatId: catId,
    expectedCatIds: [catId],
    expectedInscriptionIds: [],
    expectedPriceSats: 21_000,
    expectedSellerUtxo: { txid: cat.txid, vout: cat.vout },
    mode: 'manual',
  },
};
const ask: DeclaredCat21Intent = {
  kind: 'create_ask',
  intent: {
    catId,
    priceSats: 21_000,
    paymentAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    expectedCatIds: [catId],
    expectedInscriptionIds: [],
  },
};

function namesFor(declared: DeclaredCat21Intent): TradeNames | null {
  return declared.kind === 'transfer' ? null : { source: 'request', names };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function openDialog(
  read: () => Promise<CatUtxoContent>,
  {
    declared = transfer,
    coin = cat,
    catLoading = false,
    confirmable = false,
  }: {
    declared?: DeclaredCat21Intent;
    coin?: typeof cat;
    catLoading?: boolean;
    confirmable?: boolean;
  } = {}
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const inspectCatUtxo = vi.fn(read);
  const deps = { resolveCatUtxo: () => coin, catUtxoContent: { inspectCatUtxo } };
  const { result } = renderHook(
    () =>
      useCat21CatUnit(declared, deps, catLoading, namesFor(declared), confirmable, {
        outlookOf: () => ({ status: 'unknown' }),
        readAgain: () => Promise.resolve(),
      }),
    {
      wrapper,
    }
  );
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

it('a transfer of a person is read for the cat the request names', async () => {
  const otherCat = parseCatId('02'.repeat(32));
  const { result } = openDialog(
    () =>
      Promise.resolve(
        content([{ kind: 'cat', catId: otherCat, number: 8, satpoint: `${outpoint}:0`, sat: null }])
      ),
    { confirmable: true }
  );
  await pass(0.1);
  expect(result.current).toMatchObject({ status: 'refused', reason: 'not-on-input' });
});

const catOnly: CatUtxoContent = {
  ...content([{ kind: 'cat', catId, number: 7, satpoint: `${outpoint}:0`, sat: null }]),
  valueSats: cat.value,
};

const placeBid: DeclaredCat21Intent = {
  kind: 'place_bid',
  intent: {
    catId,
    catNumber: 7,
    expectedCatIds: [catId],
    expectedInscriptionIds: [],
    bidSats: 21_000,
    sellerPaymentAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    feeRate: 5,
  },
};

it.each([
  ['a transfer', transfer, OUTPOINT_SPENT_SENTENCES.transfer],
  ['an accept', accept, OUTPOINT_SPENT_SENTENCES.accept],
  ['an ask', ask, OUTPOINT_SPENT_SENTENCES.ask],
  ['a bid', placeBid, OUTPOINT_SPENT_SENTENCES['create-bid']],
])('%s of a coin that is spent says so for this action', async (_name, declared, sentence) => {
  const { result } = openDialog(() => Promise.resolve({ ...catOnly, spent: true }), { declared });
  await pass(0.1);
  expect(result.current).toMatchObject({ status: 'refused', message: sentence });
});
