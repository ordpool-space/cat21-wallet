import { act, renderHook } from '@testing-library/react';
import { sendingWorker } from '@tests/unit/sending-worker';
import { BroadcastNotSentError, BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { spendOf } from '@shared/cat21/spent-outpoints';

import {
  useBitcoinBroadcastTransaction,
  useBroadcastWithoutCoinRead,
} from './use-bitcoin-broadcast-transaction';

const broadcastTransaction = vi.fn<(tx: string) => Promise<Response>>();
const NETWORK = { id: 'mainnet', named: false };
let worker: ReturnType<typeof sendingWorker>;

vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'aabbccdd', accountIndex: 2 }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetworkId: () => NETWORK.id,
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useAppRequestedNetworkId: () => (NETWORK.named ? NETWORK.id : undefined),
}));
vi.mock('@app/store/ui/ui.hooks', () => ({
  useHasSwitchedAccounts: () => ({ hasSwitched: false }),
}));
beforeEach(() => {
  worker = sendingWorker(rawTx => broadcastTransaction(rawTx));
  vi.stubGlobal('chrome', { runtime: { connect: worker.connect } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});
// It reads the coins of the account as soon as it is in a component.
const checkTaproot = vi.hoisted(() => vi.fn());
vi.mock('./use-check-taproot-utxos', () => ({
  useCheckTaprootUtxos: () => {
    checkTaproot();
    return { checkIfInputsIncludeTaproot: () => Promise.resolve(false) };
  },
}));

const RAW_TX = `0200000001${'11'.repeat(32)}050000000151ffffffff01${'00'.repeat(8)}00${'00'.repeat(4)}`;
const TXID = spendOf(RAW_TX).txid;

async function broadcast(response: Response | Error) {
  broadcastTransaction.mockReset();
  if (response instanceof Error) broadcastTransaction.mockRejectedValue(response);
  else broadcastTransaction.mockResolvedValue(response);
  const onSuccess = vi.fn();
  const onError = vi.fn();
  const { result } = renderHook(() => useBitcoinBroadcastTransaction());
  await act(() =>
    result.current.broadcastTx({
      tx: RAW_TX,
      skipTaprootWarning: true,
      delayTime: 0,
      onSuccess,
      onError,
    })
  );
  return { onSuccess, onError };
}

/** Every own field of an error and of its causes, as a log would write it. */
function everythingIn(error: Error): string {
  const fields = Object.fromEntries(
    Object.getOwnPropertyNames(error).map(name => [name, Reflect.get(error, name)])
  );
  const cause = error.cause instanceof Error ? everythingIn(error.cause) : '';
  return `${JSON.stringify(fields)} ${cause}`;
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

  it('names what the transaction is for, and nothing the service worker reads itself', async () => {
    await broadcast(new Response(TXID, { status: 200 }));
    expect(worker.orders()).toEqual([
      {
        rawTx: RAW_TX,
        accountId: 'aabbccdd:2',
        isAccountNamedByRequest: false,
        unlockId: null,
        walletId: null,
        networkId: 'mainnet',
        isNetworkNamedBySite: false,
        replacedTxid: null,
      },
    ]);
  });

  it('names the transaction it replaces', async () => {
    const replacedTxid = 'ef'.repeat(32);
    broadcastTransaction.mockReset();
    broadcastTransaction.mockResolvedValue(new Response(TXID, { status: 200 }));
    const { result } = renderHook(() => useBitcoinBroadcastTransaction());
    await act(() =>
      result.current.broadcastTx({
        tx: RAW_TX,
        skipTaprootWarning: true,
        delayTime: 0,
        replacedTxid,
      })
    );
    expect(worker.orders()).toMatchObject([{ rawTx: RAW_TX, replacedTxid }]);
  });

  it('says it when a site named the network', async () => {
    NETWORK.id = 'testnet4';
    NETWORK.named = true;
    await broadcast(new Response(TXID, { status: 200 }));
    NETWORK.id = 'mainnet';
    NETWORK.named = false;
    expect(worker.orders()).toMatchObject([{ networkId: 'testnet4', isNetworkNamedBySite: true }]);
  });

  it('an unknown outcome reaches the caller as one, without the signed transaction', async () => {
    const { onError } = await broadcast(new TypeError('Failed to fetch'));
    const [error] = onError.mock.calls[0] ?? [];
    expect(error).toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect(error.message).toMatch(/^The transaction may have been sent\./);
    expect(error.signedTx).toBeNull();
    expect(everythingIn(error)).not.toContain(RAW_TX);
  });

  describe('what runs before sending', () => {
    function broadcastAfter(onBeforeSending: () => Promise<void>) {
      broadcastTransaction.mockReset();
      broadcastTransaction.mockResolvedValue(new Response(TXID, { status: 200 }));
      const onError = vi.fn();
      const { result } = renderHook(() => useBitcoinBroadcastTransaction());
      const settled = act(() =>
        result.current.broadcastTx({
          tx: RAW_TX,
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

it('the sending without the taproot check reads no coin of the account', async () => {
  checkTaproot.mockReset();
  broadcastTransaction.mockReset();
  broadcastTransaction.mockResolvedValue(new Response(TXID, { status: 200 }));
  const onSuccess = vi.fn();
  const { result } = renderHook(() => useBroadcastWithoutCoinRead());
  await act(() => result.current.broadcastTx({ tx: RAW_TX, delayTime: 0, onSuccess }));
  expect(onSuccess).toHaveBeenCalledWith(TXID);
  expect(checkTaproot).not.toHaveBeenCalled();
});
