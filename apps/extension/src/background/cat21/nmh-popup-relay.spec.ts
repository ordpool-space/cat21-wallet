import { lockManager } from '@tests/unit/request-window';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

import { relayNmhMessageThroughPopup } from './nmh-popup-relay';
import {
  type SessionStorageLike,
  cat21RequestStorageKey,
  claimCat21Outgoing,
} from './popup-bridge';
import type { Cat21MintIntent, Cat21RpcResult } from './types';

/**
 * Same in-memory storage shape as `popup-bridge.spec.ts`. Kept local
 * so the spec stays single-file readable.
 */
function makeFakeStorage(): SessionStorageLike & { state: Record<string, unknown> } {
  const state: Record<string, unknown> = {};
  return {
    state,
    set(items) {
      for (const [k, v] of Object.entries(items)) state[k] = v;
      return Promise.resolve();
    },
    get(keys) {
      const want = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of want) if (k in state) out[k] = state[k];
      return Promise.resolve(out);
    },
    remove(keys) {
      const want = Array.isArray(keys) ? keys : [keys];
      for (const k of want) delete state[k];
      return Promise.resolve();
    },
  };
}

const mintIntent: Cat21MintIntent = {
  recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  feeRate: 7,
};

const mintResult: Cat21RpcResult = {
  ok: true,
  value: { kind: 'broadcast', txid: 'deadbeef', channel: 'mempool' },
};

describe('relayNmhMessageThroughPopup', () => {
  it('stashes the intent in storage before opening the popup', async () => {
    const storage = makeFakeStorage();
    const calls: string[] = [];
    const port = { postMessage: vi.fn() };

    await relayNmhMessageThroughPopup(
      { id: 'nmh-1', type: 'cat21_mint', payload: mintIntent },
      port,
      {
        storage,
        triggerPopupOpen(route, urlParams) {
          // At this point the stash MUST already be on disk;
          // otherwise the popup races and reads `{}` from storage.
          const stashedKeys = Object.keys(storage.state);
          calls.push(`open(${route},${urlParams.get('cat21RequestId')})`);
          expect(stashedKeys.length).toBe(1);
          return Promise.resolve();
        },
        waitForPopupClose: () => new Promise<void>(() => undefined),
        waitForPopupResult() {
          calls.push('wait');
          return Promise.resolve(mintResult);
        },
      }
    );

    expect(calls).toEqual([expect.stringContaining(`open(${RouteUrls.Cat21MintConfirm},`), 'wait']);
  });

  it('posts the cat21_mint:result message with the inbound nmh id', async () => {
    const storage = makeFakeStorage();
    const port = { postMessage: vi.fn() };

    await relayNmhMessageThroughPopup(
      { id: 'nmh-abc', type: 'cat21_mint', payload: mintIntent },
      port,
      {
        storage,
        triggerPopupOpen: () => Promise.resolve(),
        waitForPopupClose: () => new Promise<void>(() => undefined),
        waitForPopupResult: () => Promise.resolve(mintResult),
      }
    );

    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_mint:result',
      id: 'nmh-abc',
      payload: mintResult,
    });
  });

  it('clears the storage entry after success so the cleared key is gone', async () => {
    const storage = makeFakeStorage();
    const port = { postMessage: vi.fn() };

    await relayNmhMessageThroughPopup(
      { id: 'nmh-1', type: 'cat21_mint', payload: mintIntent },
      port,
      {
        storage,
        triggerPopupOpen: () => Promise.resolve(),
        waitForPopupClose: () => new Promise<void>(() => undefined),
        waitForPopupResult: () => Promise.resolve(mintResult),
      }
    );

    expect(Object.keys(storage.state)).toEqual([]);
  });

  it('clears the storage entry even when popup fails (no intent leak across calls)', async () => {
    const storage = makeFakeStorage();
    const port = { postMessage: vi.fn() };

    await expect(
      relayNmhMessageThroughPopup({ id: 'nmh-1', type: 'cat21_mint', payload: mintIntent }, port, {
        storage,
        triggerPopupOpen: () => Promise.reject(new Error('popup blocked')),
        waitForPopupClose: () => new Promise<void>(() => undefined),
        waitForPopupResult: () => Promise.resolve(mintResult),
      })
    ).rejects.toThrow('popup blocked');

    expect(Object.keys(storage.state)).toEqual([]);
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['ends the request, and the agent hears a refusal', false],
    ['the storage fails: the agent hears that the outcome is unknown', true],
  ])('a window closed before anything left: %s', async (_name, isStorageBroken) => {
    const storage = makeFakeStorage();
    const port = { postMessage: vi.fn() };
    let storedAtAnswer: unknown[] = [];
    port.postMessage.mockImplementation(() => {
      storedAtAnswer = Object.values(storage.state);
    });
    await relayNmhMessageThroughPopup(
      { id: 'nmh-1', type: 'cat21_mint', payload: mintIntent },
      port,
      {
        storage: isStorageBroken
          ? { ...storage, get: () => Promise.reject(new Error('The storage failed')) }
          : storage,
        triggerPopupOpen: () => Promise.resolve(),
        waitForPopupClose: () => Promise.resolve(),
        waitForPopupResult: () => new Promise<never>(() => undefined),
      }
    );
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_mint:result',
      id: 'nmh-1',
      payload: {
        ok: false,
        value: isStorageBroken
          ? {
              reason: 'result-unknown',
              detail:
                'The transaction may have been sent. Check your activity before you try again.',
            }
          : { reason: 'transport-not-trusted-for-autonomous', detail: 'user-rejected' },
      },
    });
    expect(storedAtAnswer).toEqual([
      isStorageBroken
        ? expect.objectContaining({ intent: mintIntent })
        : { isUnsent: true, walletId: null },
    ]);
    expect(storage.state).toEqual({});
  });

  it('a window closed after its request is gone: the agent hears that the outcome is unknown', async () => {
    const storage = makeFakeStorage();
    const port = { postMessage: vi.fn() };
    await relayNmhMessageThroughPopup(
      { id: 'nmh-1', type: 'cat21_mint', payload: mintIntent },
      port,
      {
        storage,
        triggerPopupOpen: () => Promise.resolve(),
        async waitForPopupClose() {
          for (const key of Object.keys(storage.state)) await storage.remove(key);
        },
        waitForPopupResult: () => new Promise<never>(() => undefined),
      }
    );
    expect(port.postMessage.mock.calls).toEqual([
      [
        {
          type: 'cat21_mint:result',
          id: 'nmh-1',
          payload: {
            ok: false,
            value: {
              reason: 'result-unknown',
              detail:
                'The transaction may have been sent. Check your activity before you try again.',
            },
          },
        },
      ],
    ]);
  });

  it('routes each cat21_* type to its dedicated confirm URL', async () => {
    const storage = makeFakeStorage();
    const opened: RouteUrls[] = [];
    const port = { postMessage: vi.fn() };
    const deps = {
      storage,
      triggerPopupOpen(route: RouteUrls) {
        opened.push(route);
        return Promise.resolve();
      },
      waitForPopupClose: () => new Promise<void>(() => undefined),
      waitForPopupResult: () => Promise.resolve(mintResult),
    };

    await relayNmhMessageThroughPopup(
      { id: '1', type: 'cat21_mint', payload: mintIntent },
      port,
      deps
    );
    await relayNmhMessageThroughPopup(
      {
        id: '2',
        type: 'cat21_transfer',
        payload: {
          catId: 'a'.repeat(64),
          recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          feeRate: 7,
        },
      },
      port,
      deps
    );
    await relayNmhMessageThroughPopup(
      {
        id: '3',
        type: 'cat21_create_ask',
        payload: {
          catId: 'a'.repeat(64),
          expectedCatIds: ['a'.repeat(64)],
          expectedInscriptionIds: [],
          priceSats: 21000,
          paymentAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
        },
      },
      port,
      deps
    );
    await relayNmhMessageThroughPopup(
      {
        id: '4',
        type: 'cat21_accept_bid',
        payload: {
          bidPsbt: 'deadbeef',
          expectedCatId: 'a'.repeat(64),
          expectedCatIds: ['a'.repeat(64)],
          expectedInscriptionIds: [],
          expectedPriceSats: 21000,
          expectedSellerUtxo: { txid: 'a'.repeat(64), vout: 0 },
        },
      },
      port,
      deps
    );

    expect(opened).toEqual([
      RouteUrls.Cat21MintConfirm,
      RouteUrls.Cat21TransferConfirm,
      RouteUrls.Cat21CreateAskConfirm,
      RouteUrls.Cat21AcceptBidConfirm,
    ]);
  });
});

describe("the end of an agent's request", () => {
  const ARRIVED = 1_700_000_000_000;
  const NOT_ANSWERED =
    'The person did not answer in time, so nothing was sent for this request. Ask them before you call again.';
  const NOT_ANSWERED_BID =
    'The person did not answer in time, so nothing was published for this request. Ask them before you call again.';
  const TXID = 'ab'.repeat(32);

  beforeEach(() => {
    vi.stubGlobal('navigator', { locks: lockManager() });
    vi.useFakeTimers({ now: ARRIVED });
    return () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    };
  });

  function answerOf(reason: string, detail: string) {
    return {
      type: 'cat21_mint:result',
      id: 'nmh-1',
      payload: { ok: false, value: { reason, detail } },
    };
  }

  /** A mint of an agent whose window is open, until something of it is settled. */
  async function waiting({
    arrivedAt = ARRIVED,
    storage = makeFakeStorage(),
    opened = { id: 5 },
    type = 'cat21_mint',
  }: {
    arrivedAt?: number;
    storage?: ReturnType<typeof makeFakeStorage>;
    opened?: unknown;
    type?: 'cat21_mint' | 'cat21_place_bid';
  } = {}) {
    const port = { postMessage: vi.fn() };
    const closed = Promise.withResolvers<void>();
    const told = Promise.withResolvers<Cat21RpcResult>();
    let requestId = '';
    const triggerPopupOpen = vi.fn((_route: RouteUrls, params: URLSearchParams) => {
      requestId = params.get('cat21RequestId') ?? '';
      return Promise.resolve(opened);
    });
    const relayed = relayNmhMessageThroughPopup(
      { id: 'nmh-1', type, payload: mintIntent, arrivedAt },
      port,
      {
        storage,
        triggerPopupOpen,
        waitForPopupClose: () => closed.promise,
        waitForPopupResult: () => told.promise,
      }
    );
    await vi.advanceTimersByTimeAsync(0);
    return { port, storage, closed, told, relayed, requestId, triggerPopupOpen };
  }

  it('the person did not answer: nothing is sent, and the agent hears so once', async () => {
    const { port, storage, requestId, told, closed, relayed } = await waiting();
    await vi.advanceTimersByTimeAsync(49_999);
    expect(port.postMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(await claimCat21Outgoing(storage, requestId, TXID)).toBe('ended');
    told.resolve(mintResult);
    closed.resolve();
    await relayed;
    expect(port.postMessage.mock.calls).toEqual([[answerOf('broadcast-failed', NOT_ANSWERED)]]);
  });

  it('of a bid: that nothing was published', async () => {
    const { port } = await waiting({ type: 'cat21_place_bid' });
    await vi.advanceTimersByTimeAsync(50_001);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_place_bid:result',
      id: 'nmh-1',
      payload: { ok: false, value: { reason: 'broadcast-failed', detail: NOT_ANSWERED_BID } },
    });
  });

  it('something may have left right before it: the agent waits for the window', async () => {
    const { port, storage, requestId, told, relayed } = await waiting();
    await vi.advanceTimersByTimeAsync(49_999);
    expect(await claimCat21Outgoing(storage, requestId, TXID)).toBe('claimed');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(port.postMessage).not.toHaveBeenCalled();
    told.resolve(mintResult);
    await relayed;
    expect(port.postMessage.mock.calls).toEqual([
      [{ type: 'cat21_mint:result', id: 'nmh-1', payload: mintResult }],
    ]);
    expect(storage.state).toEqual({});
  });

  it.each(['the request is gone', 'the storage fails'])(
    '%s: the agent hears that the outcome is unknown, never that nothing was sent',
    async way => {
      const storage = makeFakeStorage();
      const { port, relayed } = await waiting({ storage });
      if (way === 'the request is gone') await storage.remove(Object.keys(storage.state));
      else storage.get = () => Promise.reject(new Error('The storage failed'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(port.postMessage.mock.calls).toEqual([
        [
          answerOf(
            'result-unknown',
            'The transaction may have been sent. Check your activity before you try again.'
          ),
        ],
      ]);
      await relayed;
    }
  );

  it('it counts from the arrival, not from the window', async () => {
    const { port } = await waiting({ arrivedAt: ARRIVED - 30_000 });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(port.postMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(port.postMessage).toHaveBeenCalledWith(answerOf('broadcast-failed', NOT_ANSWERED));
  });

  it('over before a window opens: none opens, and the agent hears so', async () => {
    const { port, storage, triggerPopupOpen, relayed } = await waiting({
      arrivedAt: ARRIVED - 50_000,
    });
    expect(triggerPopupOpen).not.toHaveBeenCalled();
    expect(storage.state).toEqual({});
    expect(port.postMessage.mock.calls).toEqual([
      [
        answerOf(
          'broadcast-failed',
          'The time for this request ran out, so nothing was sent for it. You may call again.'
        ),
      ],
    ]);
    await relayed;
  });

  it('the mark stays until the window is closed', async () => {
    const { port, storage, requestId, closed, relayed } = await waiting();
    await vi.advanceTimersByTimeAsync(500_000);
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(storage.state).toEqual({
      [cat21RequestStorageKey(requestId)]: { isUnsent: true, walletId: null },
    });
    closed.resolve();
    await relayed;
    expect(storage.state).toEqual({});
  });

  it('the mark goes at once when no window opened', async () => {
    const { port, storage, relayed } = await waiting({ opened: null });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(storage.state).toEqual({});
    await relayed;
  });
});
