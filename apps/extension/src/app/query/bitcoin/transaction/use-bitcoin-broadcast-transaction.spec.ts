import { act, renderHook } from '@testing-library/react';
import { BroadcastNotSentError } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import { notSentToUnlistedServer } from '@shared/broadcast-to-network';
import { ServerRefusedError } from '@shared/server-guard';

import { useBitcoinBroadcastTransaction } from './use-bitcoin-broadcast-transaction';

const broadcastTransaction = vi.fn<(tx: string) => Promise<Response>>();

vi.mock('../clients/bitcoin-client', () => ({
  useBitcoinClient: () => ({ transactionsApi: { broadcastTransaction } }),
}));
vi.mock('./use-check-taproot-utxos', () => ({
  useCheckTaprootUtxos: () => ({ checkIfInputsIncludeTaproot: () => Promise.resolve(false) }),
}));

const TXID = 'a'.repeat(64);

async function broadcast(response: Response | Error) {
  broadcastTransaction.mockReset();
  if (response instanceof Error) broadcastTransaction.mockRejectedValue(response);
  else broadcastTransaction.mockResolvedValue(response);
  const onSuccess = vi.fn();
  const onError = vi.fn();
  const { result } = renderHook(() => useBitcoinBroadcastTransaction());
  await act(() =>
    result.current.broadcastTx({
      tx: 'signed-hex',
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

  it('says that nothing was sent to a server the wallet does not ask, asked once', async () => {
    const refusal = new ServerRefusedError('https://node.example.org/api/tx');
    const { onSuccess, onError } = await broadcast(refusal);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      message: notSentToUnlistedServer,
      cause: refusal,
    });
    expect(broadcastTransaction).toHaveBeenCalledTimes(1);
  });

  it('says a failed request may have been sent', async () => {
    const { onSuccess, onError } = await broadcast(new TypeError('Failed to fetch'));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError.mock.calls[0]?.[0]?.message).toMatch(/^The transaction may have been sent\./);
  });

  describe('what runs before sending', () => {
    function broadcastAfter(onBeforeSending: () => Promise<void>) {
      broadcastTransaction.mockReset();
      broadcastTransaction.mockResolvedValue(new Response(TXID, { status: 200 }));
      const onError = vi.fn();
      const { result } = renderHook(() => useBitcoinBroadcastTransaction());
      const settled = act(() =>
        result.current.broadcastTx({
          tx: 'signed-hex',
          skipTaprootWarning: true,
          delayTime: 0,
          onBeforeSending,
          onError,
        })
      );
      return { onError, settled };
    }

    it('is waited for', async () => {
      const recorded = Promise.withResolvers<void>();
      const { settled } = broadcastAfter(() => recorded.promise);
      await new Promise(resolve => setTimeout(resolve));
      expect(broadcastTransaction).not.toHaveBeenCalled();
      recorded.resolve();
      await settled;
      expect(broadcastTransaction).toHaveBeenCalledTimes(1);
    });

    it('stops the sending when it fails', async () => {
      const failure = new Error('not recorded');
      const { onError, settled } = broadcastAfter(() => Promise.reject(failure));
      await settled;
      expect(onError).toHaveBeenCalledWith(failure);
      expect(broadcastTransaction).not.toHaveBeenCalled();
    });
  });
});
