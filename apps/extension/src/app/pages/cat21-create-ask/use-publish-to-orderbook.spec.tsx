// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { cat21OrdKeyOfCat, parseCatId } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Cat21SpendRequest, isCat21SpendRequest } from '@shared/cat21-spend-messages';

import { publishCat21Ask } from '@app/common/cat21-orderbook/cat21-orderbook-client';

import { usePublishToOrderbook } from './use-publish-to-orderbook';

/**
 * The sell form's publish on the real ask pipeline. Mocked at its IO: the
 * orderbook's POST, cat21-ord, the keys, and the service worker's side of the
 * spend port.
 */
const CAT_ID = parseCatId('bb'.repeat(32));
const SELLER_UTXO = { txid: 'bb'.repeat(32), vout: 0 };
const OPENED_AT = 5_000;

vi.mock('@app/common/cat21-orderbook/cat21-orderbook-client', () => ({ publishCat21Ask: vi.fn() }));
vi.mock('@app/common/cat21-orderbook/use-cat21-session-signer', () => ({
  useCat21SessionSigner: () => ({
    ordinalsAddress: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
    signBip322: () => Promise.resolve('sig'),
  }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'mainnet' } } }),
}));
// The package does not load in jsdom, and a publish uses nothing of it.
vi.mock('@leather.io/bitcoin', () => ({}));
vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getCat21OrdApiClient: () => ({
    fetchCat21: () => Promise.resolve({ id: cat21OrdKeyOfCat(CAT_ID), number: 7 }),
    fetchOutput: () => Promise.resolve({ value: 546, cats: [cat21OrdKeyOfCat(CAT_ID)] }),
  }),
}));

/** What the page asked the service worker. */
const asked: Cat21SpendRequest[] = [];

/** The service worker answers the page's questions with `replies` in turn, null closes the port. */
function serviceWorker(replies: (object | null)[]) {
  vi.stubGlobal('chrome', {
    runtime: {
      connect: () => {
        const answers: ((message: unknown) => void)[] = [];
        const closes: (() => void)[] = [];
        return {
          postMessage(message: unknown) {
            if (!isCat21SpendRequest(message)) throw new Error('not a spend question');
            asked.push(message);
            const reply = replies.shift();
            if (reply) answers.forEach(listener => listener(reply));
            else closes.forEach(listener => listener());
          },
          disconnect: () => undefined,
          onMessage: { addListener: (l: (message: unknown) => void) => answers.push(l) },
          onDisconnect: { addListener: (l: () => void) => closes.push(l) },
        };
      },
    },
  });
}

async function publish() {
  const now = vi.spyOn(Date, 'now').mockReturnValue(OPENED_AT);
  const { result } = renderHook(() => usePublishToOrderbook());
  now.mockRestore();
  act(() =>
    result.current.publish({
      catId: CAT_ID,
      askSats: 50_000,
      paymentAddress: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
      sellerUtxo: SELLER_UTXO,
    })
  );
  await waitFor(() => expect(result.current.state.step).toMatch(/^(success|error)$/u));
  return result.current.state;
}

const FREE = { ok: true, sats: 0 };

beforeEach(() => {
  localStorage.clear();
  asked.length = 0;
  vi.mocked(publishCat21Ask).mockReset().mockResolvedValue({ ok: true, value: undefined });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the sell form's publish asks the service worker for the cat's coin", () => {
  it('a coin nothing spent since the form opened is published', async () => {
    serviceWorker([FREE]);
    expect(await publish()).toEqual({ step: 'success', catNumber: 7 });
    expect(asked).toEqual([
      {
        source: 'cat21-spend',
        kind: 'coin-state',
        outpoint: `${SELLER_UTXO.txid}:0`,
        since: OPENED_AT,
      },
    ]);
  });

  it.each(['coin-already-spent', 'coin-maybe-spent'])('%s: nothing is posted', async reason => {
    serviceWorker([{ ok: false, reason }]);
    expect(await publish()).toMatchObject({ step: 'error', error: { code: 'cat-coin-spent' } });
    expect(publishCat21Ask).not.toHaveBeenCalled();
  });

  it.each([
    ['the list cannot be read', { ok: false, reason: 'spent-coins-unreadable' }],
    ['no answer comes', null],
  ])('%s: nothing is posted', async (_label, reply) => {
    serviceWorker([reply]);
    expect(await publish()).toMatchObject({
      step: 'error',
      error: { code: 'spent-coins-unreadable' },
    });
    expect(publishCat21Ask).not.toHaveBeenCalled();
  });

  it('a coin spent while a rejected session is renewed is not posted again', async () => {
    serviceWorker([FREE, { ok: false, reason: 'coin-already-spent' }]);
    vi.mocked(publishCat21Ask).mockResolvedValue({
      ok: false,
      error: { code: 'session-rejected' },
    });
    expect(await publish()).toMatchObject({ step: 'error', error: { code: 'cat-coin-spent' } });
    expect(publishCat21Ask).toHaveBeenCalledTimes(1);
  });
});
