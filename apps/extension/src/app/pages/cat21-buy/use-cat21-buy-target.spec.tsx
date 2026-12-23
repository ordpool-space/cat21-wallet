// @vitest-environment jsdom
/**
 * Behaviour spec for `useCat21BuyTarget`. The load-bearing rules it encodes:
 *
 *   - The ask price and seller payout address come from the shared LINK first,
 *     then fall back to the orderbook ask, NEVER from an on-chain owner lookup
 *     (payment-address-provenance HARD RULE). This spec pins that precedence:
 *     when a link value and an ask value disagree, the link wins.
 *   - cat21-ord not knowing the number (404) is `not-found`; any other failure
 *     is an error, since nobody said that there is no such cat.
 *   - a missing (or failed) ask is best-effort context, never fatal: the
 *     target still resolves `ready`, with whatever the link carried.
 *
 * Both IO seams are mocked at the module boundary: `getCat21OrdApiClient` (the
 * cat21-ord client) and `fetchCat21AskForCat` (the orderbook read). Their
 * return shapes mirror the live responses the sibling schema / orderbook-client
 * specs verify against the real servers.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NoServerError } from '@leather.io/models';

import { useCat21BuyTarget } from './use-cat21-buy-target';

const fetchCat21 = vi.fn();
const fetchCat21AskForCat = vi.fn();

vi.mock('@leather.io/services', () => ({
  getCat21OrdApiClient: () => ({ fetchCat21 }),
}));
vi.mock('@app/common/cat21-orderbook/cat21-orderbook-client', () => ({
  fetchCat21AskForCat: (...args: unknown[]) => fetchCat21AskForCat(...args),
}));

vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));

/** The cat's id (its mint txid), and cat21-ord's key for it on the wire. */
const CAT_ID = 'ab'.repeat(32);
const CAT_KEY = `${CAT_ID}i0`;

beforeEach(() => {
  fetchCat21.mockReset();
  fetchCat21AskForCat.mockReset();
});

describe('useCat21BuyTarget', () => {
  it('stays idle when the parsed target has no cat number', () => {
    const { result } = renderHook(() => useCat21BuyTarget());

    act(() =>
      result.current.resolve({ catNumber: null, askSats: null, sellerPaymentAddress: null })
    );

    expect(result.current.view).toEqual({ step: 'idle' });
    expect(fetchCat21).not.toHaveBeenCalled();
  });

  it('resolves ready from the ask on the by-number path', async () => {
    fetchCat21.mockResolvedValueOnce({ id: CAT_KEY, number: 42 });
    fetchCat21AskForCat.mockResolvedValueOnce({
      ok: true,
      value: { askSats: 21_000, payTo: 'bc1qlisting' },
    });

    const { result } = renderHook(() => useCat21BuyTarget());
    act(() => result.current.resolve({ catNumber: 42, askSats: null, sellerPaymentAddress: null }));

    await waitFor(() => expect(result.current.view.step).toBe('ready'));
    expect(result.current.view).toEqual({
      step: 'ready',
      catId: CAT_ID,
      catNumber: 42,
      askSats: 21_000,
      sellerPaymentAddress: 'bc1qlisting',
    });
    // by-number path resolves the cat number as a string for cat21-ord.
    expect(fetchCat21).toHaveBeenCalledWith('42', undefined);
    // The ask comes from the orderbook of the network the wallet is on.
    expect(fetchCat21AskForCat).toHaveBeenCalledWith({ catNumber: 42, network: 'mainnet' });
  });

  it('prefers the LINK ask + payTo over the ask (payment-address provenance)', async () => {
    fetchCat21.mockResolvedValueOnce({ id: CAT_KEY, number: 42 });
    // The ask disagrees with the link on BOTH fields.
    fetchCat21AskForCat.mockResolvedValueOnce({
      ok: true,
      value: { askSats: 999, payTo: 'bc1qlisting' },
    });

    const { result } = renderHook(() => useCat21BuyTarget());
    act(() =>
      result.current.resolve({
        catNumber: 42,
        askSats: 21_000,
        sellerPaymentAddress: 'bc1qfromlink',
      })
    );

    await waitFor(() => expect(result.current.view.step).toBe('ready'));
    if (result.current.view.step !== 'ready') throw new Error('narrowing');
    // Link wins on both: the value the seller pinned in the shared link.
    expect(result.current.view.askSats).toBe(21_000);
    expect(result.current.view.sellerPaymentAddress).toBe('bc1qfromlink');
  });

  it('falls back to the ask when the link carried neither ask nor payTo', async () => {
    fetchCat21.mockResolvedValueOnce({ id: CAT_KEY, number: 7 });
    fetchCat21AskForCat.mockResolvedValueOnce({
      ok: true,
      value: { askSats: 5000, payTo: 'bc1qlisting' },
    });

    const { result } = renderHook(() => useCat21BuyTarget());
    act(() => result.current.resolve({ catNumber: 7, askSats: null, sellerPaymentAddress: null }));

    await waitFor(() => expect(result.current.view.step).toBe('ready'));
    if (result.current.view.step !== 'ready') throw new Error('narrowing');
    expect(result.current.view.askSats).toBe(5000);
    expect(result.current.view.sellerPaymentAddress).toBe('bc1qlisting');
  });

  it('resolves ready with nulls when there is no ask and no link data', async () => {
    fetchCat21.mockResolvedValueOnce({ id: CAT_KEY, number: 42 });
    fetchCat21AskForCat.mockResolvedValueOnce({ ok: true, value: null });

    const { result } = renderHook(() => useCat21BuyTarget());
    act(() => result.current.resolve({ catNumber: 42, askSats: null, sellerPaymentAddress: null }));

    await waitFor(() => expect(result.current.view.step).toBe('ready'));
    expect(result.current.view).toEqual({
      step: 'ready',
      catId: CAT_ID,
      catNumber: 42,
      askSats: null,
      sellerPaymentAddress: null,
    });
  });

  it('treats a failed ask read as best-effort (still ready, using link data)', async () => {
    fetchCat21.mockResolvedValueOnce({ id: CAT_KEY, number: 42 });
    fetchCat21AskForCat.mockResolvedValueOnce({ ok: false, error: { code: 'network-error' } });

    const { result } = renderHook(() => useCat21BuyTarget());
    act(() =>
      result.current.resolve({
        catNumber: 42,
        askSats: 21_000,
        sellerPaymentAddress: 'bc1qfromlink',
      })
    );

    await waitFor(() => expect(result.current.view.step).toBe('ready'));
    if (result.current.view.step !== 'ready') throw new Error('narrowing');
    // Ask failed, but the link data carries the target through.
    expect(result.current.view.askSats).toBe(21_000);
    expect(result.current.view.sellerPaymentAddress).toBe('bc1qfromlink');
  });

  it('is not-found when cat21-ord does not know the cat number', async () => {
    fetchCat21.mockRejectedValueOnce(
      Object.assign(new Error('404'), { response: { status: 404 } })
    );

    const { result } = renderHook(() => useCat21BuyTarget());
    act(() =>
      result.current.resolve({ catNumber: 999999, askSats: null, sellerPaymentAddress: null })
    );

    await waitFor(() => expect(result.current.view.step).toBe('not-found'));
    // A cat that doesn't exist must never reach the ask read.
    expect(fetchCat21AskForCat).not.toHaveBeenCalled();
  });

  it.each([
    [new NoServerError('cat21-ord', 'signet'), 'this network has no list of cats.'],
    [new Error('Network Error'), 'the list of cats did not answer. Try again.'],
    [
      Object.assign(new Error('503'), { response: { status: 503 } }),
      'the list of cats did not answer. Try again.',
    ],
  ])('is an error, not an unknown cat, when nobody answered: %s', async (error, detail) => {
    fetchCat21.mockRejectedValueOnce(error);

    const { result } = renderHook(() => useCat21BuyTarget());
    act(() => result.current.resolve({ catNumber: 42, askSats: null, sellerPaymentAddress: null }));

    await waitFor(() => expect(result.current.view).toEqual({ step: 'error', detail }));
    expect(fetchCat21AskForCat).not.toHaveBeenCalled();
  });

  it('reset returns the view to idle', async () => {
    fetchCat21.mockResolvedValueOnce({ id: CAT_KEY, number: 42 });
    fetchCat21AskForCat.mockResolvedValueOnce({ ok: true, value: null });

    const { result } = renderHook(() => useCat21BuyTarget());
    act(() => result.current.resolve({ catNumber: 42, askSats: null, sellerPaymentAddress: null }));
    await waitFor(() => expect(result.current.view.step).toBe('ready'));

    act(() => result.current.reset());
    await waitFor(() => expect(result.current.view).toEqual({ step: 'idle' }));
  });
});
