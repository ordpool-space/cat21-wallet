import { act, renderHook } from '@testing-library/react';
import { BroadcastNotSentError } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import { useBitcoinBroadcastTransaction } from './use-bitcoin-broadcast-transaction';

const broadcastTransaction = vi.fn<(tx: string) => Promise<Response>>();

vi.mock('../clients/bitcoin-client', () => ({
  useBitcoinClient: () => ({ transactionsApi: { broadcastTransaction } }),
}));
vi.mock('./use-check-taproot-utxos', () => ({
  useCheckTaprootUtxos: () => ({ checkIfInputsIncludeTaproot: () => Promise.resolve(false) }),
}));

const TXID = 'a'.repeat(64);
/** A signed transaction in raw hex: one input, `11…11`:5, and one empty output. */
const SIGNED_HEX = `0200000001${'11'.repeat(32)}0500000000ffffffff01${'00'.repeat(13)}`;

/** What the page tells the service worker over its port. */
const toWorker = vi.fn();

async function broadcast(response: Response | Error) {
  broadcastTransaction.mockReset();
  toWorker.mockReset();
  vi.stubGlobal('chrome', {
    runtime: {
      connect: () => ({
        postMessage: toWorker,
        disconnect: () => undefined,
        onMessage: {
          addListener: (reply: (message: unknown) => void) => reply({ ok: true, sats: 0 }),
        },
        onDisconnect: { addListener: () => undefined },
      }),
    },
  });
  if (response instanceof Error) broadcastTransaction.mockRejectedValue(response);
  else broadcastTransaction.mockResolvedValue(response);
  const onSuccess = vi.fn();
  const onError = vi.fn();
  const { result } = renderHook(() => useBitcoinBroadcastTransaction());
  await act(() =>
    result.current.broadcastTx({
      tx: SIGNED_HEX,
      skipTaprootWarning: true,
      delayTime: 0,
      onSuccess,
      onError,
    })
  );
  return { onSuccess, onError };
}

describe('useBitcoinBroadcastTransaction', () => {
  it('hands the txid of an accepted broadcast to onSuccess', async () => {
    const { onSuccess, onError } = await broadcast(new Response(TXID, { status: 200 }));
    expect(onSuccess).toHaveBeenCalledWith(TXID);
    expect(onError).not.toHaveBeenCalled();
  });

  it('says a busy API took nothing and when to try again, and sends once', async () => {
    const { onSuccess, onError } = await broadcast(
      new Response('busy, retry shortly', { status: 503, headers: { 'Retry-After': '10' } })
    );
    expect(onSuccess).not.toHaveBeenCalled();
    const [error] = onError.mock.calls[0] ?? [];
    expect(error).toBeInstanceOf(BroadcastNotSentError);
    expect(error.message).toBe(
      'The network is busy and did not take the transaction. Nothing was sent. Try again in 10 seconds.'
    );
    expect(broadcastTransaction).toHaveBeenCalledTimes(1);
  });

  it('keeps the node’s reject reason in the error', async () => {
    const { onError } = await broadcast(
      new Response('sendrawtransaction RPC error: min relay fee not met', { status: 400 })
    );
    expect(onError.mock.calls[0]?.[0]?.message).toContain('min relay fee not met');
  });

  it('never reads a 200 without a txid as a broadcast, and says it may have been sent', async () => {
    const { onSuccess, onError } = await broadcast(
      new Response('<!doctype html>', { status: 200 })
    );
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError.mock.calls[0]?.[0]?.message).toMatch(
      /^The transaction may have been sent\. Check your wallet activity before you try again\./
    );
  });

  it('says a failed request may have been sent', async () => {
    const { onSuccess, onError } = await broadcast(new TypeError('Failed to fetch'));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError.mock.calls[0]?.[0]?.message).toMatch(/^The transaction may have been sent\./);
  });

  function coinsSpent(outcome: string) {
    const outpoints = [`${'11'.repeat(32)}:5`];
    return { source: 'cat21-spend', kind: 'coins-spent', outcome, outpoints };
  }
  it.each([
    ['a sent transaction', () => new Response(TXID, { status: 200 }), [[coinsSpent('sent')]]],
    ['an unclear outcome', () => new TypeError('Failed to fetch'), [[coinsSpent('unclear')]]],
    ['a refusal, which sent nothing', () => new Response('dust', { status: 400 }), []],
  ])('tells the agent which coins it may not spend after %s', async (_label, answer, told) => {
    await broadcast(answer());
    expect(toWorker.mock.calls).toEqual(told);
  });

  it('a service worker that cannot be reached changes nothing for the sender', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sent = broadcast(new Response(TXID, { status: 200 }));
    vi.stubGlobal('chrome', { runtime: {} });
    expect((await sent).onSuccess).toHaveBeenCalledWith(TXID);
  });
});
