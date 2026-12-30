import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type RouteUrls, RouteUrls as Routes } from '@shared/route-urls';

import { attachNativeHostToPopupRelay } from './attach-native-host-to-popup-relay';
import { type SessionStorageLike } from './popup-bridge';
import type { Cat21MintIntent, Cat21PlaceBidIntent } from './types';

/** No readable network, so no hello: the relay's other behaviour, unchanged. */
const NO_HELLO = { readNetwork: () => null, subscribe: () => () => undefined };

function makeFakePort() {
  const listeners: ((msg: unknown) => void)[] = [];
  const postMessage = vi.fn();
  return {
    postMessage,
    onMessage: {
      addListener(l: (msg: unknown) => void) {
        listeners.push(l);
      },
    },
    onDisconnect: {
      addListener() {
        // not exercised in these tests; the disconnect-listener
        // wiring is the production-only path and lives in iter 12g
      },
    },
    /** Fire a message synchronously to all attached listeners. */
    fire(msg: unknown) {
      for (const l of listeners) l(msg);
    },
  };
}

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

/**
 * Read-only probe stand-ins for the mutating-flow specs that
 * shouldn't touch the probe surface. Each method throws so a test
 * that accidentally routes a mutating message through the probe
 * handler fails loudly.
 */
function throwingProbes() {
  return {
    listCatsAtActiveAccount: () =>
      Promise.reject(new Error('probe should not be called by mutating spec')),
    readWalletStatus: () => {
      throw new Error('probe should not be called by mutating spec');
    },
    orderbookAsks: () => Promise.reject(new Error('not called')),
    orderbookBids: () => Promise.reject(new Error('not called')),
    readFeeRates: () => Promise.reject(new Error('not called')),
    readCat21OrdStatus: () =>
      Promise.reject(new Error('probe should not be called by mutating spec')),
  };
}

/**
 * Background-runner stand-in for the specs whose requests are not autonomous:
 * a request that reaches it fails the test loudly.
 */
function noAcceptBid(): Promise<never> {
  return Promise.reject(new Error('resolveAcceptBid should not be called by this spec'));
}

function noAutonomousCall(): Promise<never> {
  return Promise.reject(new Error('runAutonomous should not be called by this spec'));
}

interface FakeSender {
  id?: string;
  tab?: unknown;
  url?: string;
}
function makeFakeOnMessage() {
  const listeners = new Set<(msg: unknown, sender?: FakeSender) => void>();
  return {
    onMessage: {
      addListener(l: (msg: unknown, sender?: FakeSender) => void) {
        listeners.add(l);
      },
      removeListener(l: (msg: unknown, sender?: FakeSender) => void) {
        listeners.delete(l);
      },
    },
    /** Used by tests to deliver a result envelope back from the "popup". */
    deliver(msg: unknown, sender: FakeSender = { id: 'own-ext-id' }) {
      for (const l of [...listeners]) l(msg, sender);
    },
  };
}

/** Default verifier these specs wire: accepts the spec's own-ext id. */
function acceptOwnSpecExt(sender: FakeSender | undefined): boolean {
  return sender?.id === 'own-ext-id' && sender?.tab === undefined;
}

const mintIntent: Cat21MintIntent = {
  recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  feeRate: 7,
};

const buyIntent: Cat21PlaceBidIntent = {
  catId: 'a'.repeat(64),
  expectedCatIds: ['a'.repeat(64)],
  expectedInscriptionIds: [],
  bidSats: 50_000,
  sellerPaymentAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  feeRate: 7,
  catNumber: 42,
};

describe('attachNativeHostToPopupRelay', () => {
  it('round-trips one cat21_mint NMH call through the popup-result bus', async () => {
    const port = makeFakePort();
    const storage = makeFakeStorage();
    const bus = makeFakeOnMessage();
    const openedRoutes: RouteUrls[] = [];

    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage,
      onMessage: bus.onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: noAcceptBid,
      triggerPopupOpen(route, urlParams) {
        openedRoutes.push(route);
        const requestId = urlParams.get('cat21RequestId');
        // Simulate the popup posting a result back AFTER
        // `waitForPopupResult` has set up its subscribe listener.
        // setTimeout(0) drains current microtasks first, ensuring
        // subscribe is registered before deliver fires.
        setTimeout(() => {
          bus.deliver({
            source: 'cat21-result-bus',
            requestId,
            result: {
              ok: true,
              value: { kind: 'broadcast', txid: 'deadbeef', channel: 'mempool' },
            },
          });
        }, 0);
        return Promise.resolve();
      },
    });

    port.fire({ type: 'cat21_mint', id: 'nmh-abc', payload: mintIntent });

    // Drain the macrotask queue (the deliver is on setTimeout(0)) +
    // microtasks until postMessage fires. Bounded to avoid runaway.
    for (let i = 0; i < 50 && port.postMessage.mock.calls.length === 0; i++) {
      await new Promise(r => setTimeout(r, 0));
    }

    expect(openedRoutes).toEqual([Routes.Cat21MintConfirm]);
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_mint:result',
      id: 'nmh-abc',
      payload: {
        ok: true,
        value: { kind: 'broadcast', txid: 'deadbeef', channel: 'mempool' },
      },
    });
    expect(Object.keys(storage.state)).toEqual([]);
  });

  it('routes a cat21_place_bid NMH call to the buy-confirm popup and relays its result', async () => {
    // Regression: the relay's mutating-type guard omitted cat21_place_bid, so an
    // NMH buy was silently dropped and the agent hung until the host's 60s
    // timeout. It must open the buy-confirm popup like the other four.
    const port = makeFakePort();
    const storage = makeFakeStorage();
    const bus = makeFakeOnMessage();
    const openedRoutes: RouteUrls[] = [];

    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage,
      onMessage: bus.onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: noAcceptBid,
      triggerPopupOpen(route, urlParams) {
        openedRoutes.push(route);
        const requestId = urlParams.get('cat21RequestId');
        setTimeout(() => {
          bus.deliver({
            source: 'cat21-result-bus',
            requestId,
            result: {
              ok: true,
              value: { kind: 'bid', bidSats: 50_000, catNumber: 42, psbtBase64: 'cHNidP8=' },
            },
          });
        }, 0);
        return Promise.resolve();
      },
    });

    port.fire({ type: 'cat21_place_bid', id: 'nmh-buy', payload: buyIntent });

    for (let i = 0; i < 50 && port.postMessage.mock.calls.length === 0; i++) {
      await new Promise(r => setTimeout(r, 0));
    }

    expect(openedRoutes).toEqual([Routes.Cat21BuyConfirm]);
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_place_bid:result',
      id: 'nmh-buy',
      payload: {
        ok: true,
        value: { kind: 'bid', bidSats: 50_000, catNumber: 42, psbtBase64: 'cHNidP8=' },
      },
    });
    expect(Object.keys(storage.state)).toEqual([]);
  });

  it('runs an autonomous request in the background and opens no window', async () => {
    const port = makeFakePort();
    const triggerPopupOpen = vi.fn(() => Promise.resolve());
    const answer = {
      ok: true as const,
      value: { kind: 'broadcast' as const, txid: 'tx1', channel: 'mempool' as const },
    };
    const runAutonomous = vi.fn(() => Promise.resolve(answer));
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous,
      resolveAcceptBid: noAcceptBid,
      triggerPopupOpen,
    });

    const autoMint: Cat21MintIntent = { ...mintIntent, mode: 'autonomous' };
    port.fire({ type: 'cat21_mint', id: 'auto-1', payload: autoMint });
    for (let i = 0; i < 20 && port.postMessage.mock.calls.length === 0; i++) {
      await new Promise(r => setTimeout(r, 0));
    }

    expect(runAutonomous).toHaveBeenCalledWith({
      type: 'cat21_mint',
      payload: autoMint,
      arrivedAt: expect.any(Number),
    });
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_mint:result',
      id: 'auto-1',
      payload: answer,
    });
    expect(triggerPopupOpen).not.toHaveBeenCalled();
  });

  it('keeps the confirm dialog for a manual request over MCP, and runs nothing in the background', async () => {
    const port = makeFakePort();
    const runAutonomous = vi.fn(noAutonomousCall);
    const openedRoutes: RouteUrls[] = [];
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous,
      resolveAcceptBid: noAcceptBid,
      triggerPopupOpen(route) {
        openedRoutes.push(route);
        return Promise.resolve();
      },
    });

    port.fire({ type: 'cat21_mint', id: 'manual-1', payload: { ...mintIntent, mode: 'manual' } });
    for (let i = 0; i < 20 && openedRoutes.length === 0; i++) {
      await new Promise(r => setTimeout(r, 0));
    }

    expect(openedRoutes).toEqual([Routes.Cat21MintConfirm]);
    expect(runAutonomous).not.toHaveBeenCalled();
  });

  it('serializes concurrent autonomous requests: the second call starts only after the first answered', async () => {
    // HARD RULE #12: the caps check of one call sees the spend the call before
    // it booked. The relay drains autonomous calls one at a time.
    const port = makeFakePort();
    const started: string[] = [];
    const finish: ((value: {
      ok: true;
      value: { kind: 'broadcast'; txid: string; channel: 'mempool' };
    }) => void)[] = [];
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous(request) {
        started.push(request.type);
        return new Promise(resolve => finish.push(resolve));
      },
      resolveAcceptBid: noAcceptBid,
      triggerPopupOpen: () => Promise.reject(new Error('no window in autonomous mode')),
    });

    const autoMint: Cat21MintIntent = { ...mintIntent, mode: 'autonomous' };
    port.fire({ type: 'cat21_mint', id: 'auto-1', payload: autoMint });
    port.fire({ type: 'cat21_mint', id: 'auto-2', payload: autoMint });

    // The first runs; the second waits behind it.
    for (let i = 0; i < 20 && started.length === 0; i++) {
      await new Promise(r => setTimeout(r, 0));
    }
    await new Promise(r => setTimeout(r, 0));
    expect(started).toHaveLength(1);

    // The first's answer advances the queue.
    finish[0]({ ok: true, value: { kind: 'broadcast', txid: 'tx1', channel: 'mempool' } });
    for (let i = 0; i < 20 && started.length === 1; i++) {
      await new Promise(r => setTimeout(r, 0));
    }
    expect(started).toHaveLength(2);

    finish[1]({ ok: true, value: { kind: 'broadcast', txid: 'tx2', channel: 'mempool' } });
    for (let i = 0; i < 20 && port.postMessage.mock.calls.length < 2; i++) {
      await new Promise(r => setTimeout(r, 0));
    }
    expect(port.postMessage).toHaveBeenCalledTimes(2);
  });

  it('frees the autonomous queue with result-unknown when a call never answers (120s), and posts no second answer', async () => {
    // Guards the head-of-line-blocking branch: a call whose read or broadcast
    // never answers would stall every later autonomous request. The 120s bound
    // frees the queue; the stalled call can still sign, so the outcome is
    // unknown, and its own late answer is not posted a second time.
    vi.useFakeTimers();
    try {
      const port = makeFakePort();
      const started: string[] = [];
      const finish: ((value: {
        ok: true;
        value: { kind: 'broadcast'; txid: string; channel: 'mempool' };
      }) => void)[] = [];
      attachNativeHostToPopupRelay({
        hello: NO_HELLO,
        port,
        storage: makeFakeStorage(),
        onMessage: makeFakeOnMessage().onMessage,
        readOnlyProbes: throwingProbes(),
        verifyResultBusSender: acceptOwnSpecExt,
        runAutonomous(request) {
          started.push(request.type);
          return new Promise(resolve => finish.push(resolve));
        },
        resolveAcceptBid: noAcceptBid,
        triggerPopupOpen: () => Promise.reject(new Error('no window in autonomous mode')),
      });

      const autoMint: Cat21MintIntent = { ...mintIntent, mode: 'autonomous' };
      port.fire({ type: 'cat21_mint', id: 'auto-stuck', payload: autoMint });
      port.fire({ type: 'cat21_mint', id: 'auto-next', payload: autoMint });

      await vi.advanceTimersByTimeAsync(0);
      expect(started).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(120_000);
      expect(port.postMessage).toHaveBeenCalledWith({
        type: 'cat21_mint:result',
        id: 'auto-stuck',
        payload: {
          ok: false,
          value: {
            reason: 'result-unknown',
            detail: expect.stringMatching(/exceeded .*may still carry it out/),
          },
        },
      });
      expect(started).toHaveLength(2);

      // The stalled call answers late: nothing more goes out for its id.
      finish[0]({ ok: true, value: { kind: 'broadcast', txid: 'late', channel: 'mempool' } });
      await vi.advanceTimersByTimeAsync(0);
      const forStuck = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === 'object' && msg !== null && 'id' in msg && msg.id === 'auto-stuck'
      );
      expect(forStuck).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes a typed broadcast-failed denial back over the port when the popup-open call throws', async () => {
    const port = makeFakePort();
    const storage = makeFakeStorage();
    const bus = makeFakeOnMessage();

    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage,
      onMessage: bus.onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: noAcceptBid,
      triggerPopupOpen: () => Promise.reject(new Error('popup blocked by Chrome')),
    });

    port.fire({ type: 'cat21_mint', id: 'nmh-err', payload: mintIntent });

    for (let i = 0; i < 50 && port.postMessage.mock.calls.length === 0; i++) {
      await Promise.resolve();
    }

    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_mint:result',
      id: 'nmh-err',
      payload: {
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: 'relay-error: popup blocked by Chrome',
        },
      },
    });
    // Storage is cleared in the relay's finally even on the error path.
    expect(Object.keys(storage.state)).toEqual([]);
  });

  it('silently ignores noise on the port that is neither a probe nor a mutating envelope', () => {
    const port = makeFakePort();
    const storage = makeFakeStorage();
    const bus = makeFakeOnMessage();

    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage,
      onMessage: bus.onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: noAcceptBid,
      triggerPopupOpen: () => Promise.resolve(),
    });

    port.fire({ type: 'unknown_method', id: '99' });
    port.fire('plain-string-noise');
    port.fire(null);

    expect(port.postMessage).not.toHaveBeenCalled();
    expect(Object.keys(storage.state)).toEqual([]);
  });

  it('routes list_cats through the read-only probe handler without opening the popup', async () => {
    const port = makeFakePort();
    const storage = makeFakeStorage();
    const bus = makeFakeOnMessage();
    let popupOpened = false;

    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage,
      onMessage: bus.onMessage,
      triggerPopupOpen: () => {
        popupOpened = true;
        return Promise.resolve();
      },
      readOnlyProbes: {
        listCatsAtActiveAccount: () => Promise.resolve(['cat-a', 'cat-b']),
        readWalletStatus: () => {
          throw new Error('not called');
        },
        orderbookAsks: () => Promise.reject(new Error('not called')),
        orderbookBids: () => Promise.reject(new Error('not called')),
        readFeeRates: () => Promise.reject(new Error('not called')),
        readCat21OrdStatus: () => Promise.reject(new Error('not called')),
      },
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: noAcceptBid,
    });

    port.fire({ type: 'list_cats', id: 'probe-1' });

    for (let i = 0; i < 50 && port.postMessage.mock.calls.length === 0; i++) {
      await new Promise(r => setTimeout(r, 0));
    }

    expect(popupOpened).toBe(false);
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'list_cats:result',
      id: 'probe-1',
      payload: ['cat-a', 'cat-b'],
    });
    expect(Object.keys(storage.state)).toEqual([]);
  });

  it('round-trips wallet_status synchronously over the port', async () => {
    const port = makeFakePort();
    const storage = makeFakeStorage();
    const bus = makeFakeOnMessage();

    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage,
      onMessage: bus.onMessage,
      triggerPopupOpen: () => Promise.reject(new Error('not called')),
      readOnlyProbes: {
        listCatsAtActiveAccount: () => Promise.reject(new Error('not called')),
        readWalletStatus: () =>
          Promise.resolve({
            network: 'testnet',
            accountId: 'fp:7',
            agentMode: { enabled: false },
          }),
        orderbookAsks: () => Promise.reject(new Error('not called')),
        orderbookBids: () => Promise.reject(new Error('not called')),
        readFeeRates: () => Promise.reject(new Error('not called')),
        readCat21OrdStatus: () => Promise.reject(new Error('not called')),
      },
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: noAcceptBid,
    });

    port.fire({ type: 'wallet_status', id: 'probe-2' });

    for (let i = 0; i < 50 && port.postMessage.mock.calls.length === 0; i++) {
      await new Promise(r => setTimeout(r, 0));
    }

    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'wallet_status:result',
      id: 'probe-2',
      payload: { network: 'testnet', accountId: 'fp:7', agentMode: { enabled: false } },
    });
  });

  it('cat21_ord_status reports reachable:false-with-error when the deps call rejects', async () => {
    const port = makeFakePort();
    const storage = makeFakeStorage();
    const bus = makeFakeOnMessage();

    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage,
      onMessage: bus.onMessage,
      triggerPopupOpen: () => Promise.reject(new Error('not called')),
      readOnlyProbes: {
        listCatsAtActiveAccount: () => Promise.reject(new Error('not called')),
        readWalletStatus: () => {
          throw new Error('not called');
        },
        orderbookAsks: () => Promise.reject(new Error('not called')),
        orderbookBids: () => Promise.reject(new Error('not called')),
        readFeeRates: () => Promise.reject(new Error('not called')),
        readCat21OrdStatus: () => Promise.reject(new Error('ECONNREFUSED')),
      },
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: noAcceptBid,
    });

    port.fire({ type: 'cat21_ord_status', id: 'probe-3' });

    for (let i = 0; i < 50 && port.postMessage.mock.calls.length === 0; i++) {
      await new Promise(r => setTimeout(r, 0));
    }

    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_ord_status:result',
      id: 'probe-3',
      payload: { reachable: false, error: 'ECONNREFUSED' },
    });
  });
});

describe('attachNativeHostToPopupRelay hello', () => {
  function setup(initialNetwork: string | null) {
    let network = initialNetwork;
    const subscribers = new Set<() => void>();
    const disconnectListeners: (() => void)[] = [];
    const postMessage = vi.fn();
    const port = {
      postMessage,
      onMessage: { addListener: vi.fn() },
      onDisconnect: {
        addListener(l: () => void) {
          disconnectListeners.push(l);
        },
      },
    };
    attachNativeHostToPopupRelay({
      hello: {
        readNetwork: () => network,
        subscribe(listener) {
          subscribers.add(listener);
          return () => subscribers.delete(listener);
        },
      },
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      triggerPopupOpen: () => Promise.resolve(),
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: () => true,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: noAcceptBid,
    });
    return {
      postMessage,
      setNetwork(next: string | null) {
        network = next;
        for (const s of [...subscribers]) s();
      },
      disconnect() {
        for (const l of disconnectListeners) l();
      },
      subscriberCount: () => subscribers.size,
    };
  }

  it('sends hello with the protocol version and the network on connect', () => {
    const { postMessage } = setup('regtest');
    expect(postMessage.mock.calls).toEqual([
      [{ type: 'hello', payload: { protocolVersion: 1, network: 'regtest' } }],
    ]);
  });

  it('sends a fresh hello when the network changes, and none when it stays the same', () => {
    const { postMessage, setNetwork } = setup('regtest');
    setNetwork('regtest');
    setNetwork('mainnet');
    expect(postMessage.mock.calls).toEqual([
      [{ type: 'hello', payload: { protocolVersion: 1, network: 'regtest' } }],
      [{ type: 'hello', payload: { protocolVersion: 1, network: 'mainnet' } }],
    ]);
  });

  it('sends no hello while the network is unreadable, and one as soon as it is known', () => {
    const { postMessage, setNetwork } = setup(null);
    expect(postMessage).not.toHaveBeenCalled();
    setNetwork('signet');
    expect(postMessage.mock.calls).toEqual([
      [{ type: 'hello', payload: { protocolVersion: 1, network: 'signet' } }],
    ]);
  });

  it('stops listening for network changes when the port disconnects', () => {
    const { disconnect, subscriberCount } = setup('regtest');
    expect(subscriberCount()).toBe(1);
    disconnect();
    expect(subscriberCount()).toBe(0);
  });
});

describe('cat21_accept_bid: resolved to the matching bid, run as cat21_accept_bid', () => {
  const acceptIntent = {
    bidPsbt: 'cHNidP8-bid',
    expectedCatId: 'aa'.repeat(32),
    expectedCatIds: ['aa'.repeat(32)],
    expectedInscriptionIds: [],
    expectedPriceSats: 40_000,
    expectedSellerUtxo: { txid: 'cc'.repeat(32), vout: 1 },
  };

  async function drain(port: ReturnType<typeof makeFakePort>) {
    for (let i = 0; i < 50 && port.postMessage.mock.calls.length === 0; i++) {
      await new Promise(r => setTimeout(r, 0));
    }
  }

  it('autonomous: runs the resolved accept in the background, answers as cat21_accept_bid', async () => {
    const port = makeFakePort();
    const answer = {
      ok: true as const,
      value: { kind: 'broadcast' as const, txid: 'aa', channel: 'mempool' as const },
    };
    const runAutonomous = vi.fn(() => Promise.resolve(answer));
    const resolveAcceptBid = vi.fn((_payload: unknown) =>
      Promise.resolve({
        ok: true as const,
        intent: { ...acceptIntent, mode: 'autonomous' as const },
      })
    );
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous,
      resolveAcceptBid,
      triggerPopupOpen: () => Promise.reject(new Error('no window in autonomous mode')),
    });
    const payload = {
      catId: acceptIntent.expectedCatId,
      expectedCatIds: [acceptIntent.expectedCatId],
      expectedInscriptionIds: [],
      bidSats: 40_000,
      mode: 'autonomous',
    };
    port.fire({ type: 'cat21_accept_bid', id: 'bid-1', payload });
    await drain(port);

    expect(resolveAcceptBid).toHaveBeenCalledWith(payload);
    expect(runAutonomous).toHaveBeenCalledWith({
      type: 'cat21_accept_bid',
      payload: { ...acceptIntent, mode: 'autonomous' },
      arrivedAt: expect.any(Number),
    });
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_accept_bid:result',
      id: 'bid-1',
      payload: answer,
    });
  });

  it('the pasted form (with bidPsbt) runs the accept as sent, the orderbook is not asked', async () => {
    const port = makeFakePort();
    const answer = {
      ok: true as const,
      value: { kind: 'broadcast' as const, txid: 'dd', channel: 'mempool' as const },
    };
    const runAutonomous = vi.fn(() => Promise.resolve(answer));
    const resolveAcceptBid = vi.fn(noAcceptBid);
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous,
      resolveAcceptBid,
      triggerPopupOpen: () => Promise.reject(new Error('no window in autonomous mode')),
    });
    const payload = { ...acceptIntent, mode: 'autonomous' as const };
    port.fire({ type: 'cat21_accept_bid', id: 'bid-3', payload });
    await drain(port);

    expect(resolveAcceptBid).not.toHaveBeenCalled();
    expect(runAutonomous).toHaveBeenCalledWith({
      type: 'cat21_accept_bid',
      payload,
      arrivedAt: expect.any(Number),
    });
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_accept_bid:result',
      id: 'bid-3',
      payload: answer,
    });
  });

  it('manual: opens the accept-bid confirm with the resolved intent, answers as cat21_accept_bid', async () => {
    const port = makeFakePort();
    const storage = makeFakeStorage();
    const bus = makeFakeOnMessage();
    const openedRoutes: RouteUrls[] = [];
    const stashed: unknown[] = [];
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage,
      onMessage: bus.onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: () => Promise.resolve({ ok: true as const, intent: acceptIntent }),
      triggerPopupOpen(route, urlParams) {
        openedRoutes.push(route);
        const requestId = urlParams.get('cat21RequestId');
        stashed.push(...Object.values(storage.state));
        setTimeout(() => {
          bus.deliver({
            source: 'cat21-result-bus',
            requestId,
            result: { ok: true, value: { kind: 'broadcast', txid: 'bb', channel: 'mempool' } },
          });
        }, 0);
        return Promise.resolve();
      },
    });
    port.fire({
      type: 'cat21_accept_bid',
      id: 'bid-2',
      payload: {
        catId: acceptIntent.expectedCatId,
        expectedCatIds: [acceptIntent.expectedCatId],
        expectedInscriptionIds: [],
        bidSats: 40_000,
      },
    });
    await drain(port);

    expect(openedRoutes).toEqual([Routes.Cat21AcceptBidConfirm]);
    expect(stashed).toEqual([
      {
        intent: acceptIntent,
        transport: 'mcp-nmh',
        walletId: null,
        stashedAt: expect.any(Number),
      },
    ]);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_accept_bid:result',
      id: 'bid-2',
      payload: { ok: true, value: { kind: 'broadcast', txid: 'bb', channel: 'mempool' } },
    });
  });

  it('a refused resolution is the answer: nothing runs, no window opens', async () => {
    const port = makeFakePort();
    const refusal = {
      ok: false as const,
      value: { reason: 'intent-shape-invalid' as const, detail: 'no open bid' },
    };
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: () => Promise.resolve({ ok: false as const, result: refusal }),
      triggerPopupOpen: () => Promise.reject(new Error('no window for a refused bid')),
    });
    port.fire({ type: 'cat21_accept_bid', id: 'bid-3', payload: { mode: 'autonomous' } });
    await drain(port);
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_accept_bid:result',
      id: 'bid-3',
      payload: refusal,
    });
  });

  it('a failed bid read is a typed denial, never a hang', async () => {
    const port = makeFakePort();
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous: noAutonomousCall,
      resolveAcceptBid: () => Promise.reject(new Error('The orderbook answered HTTP 502')),
      triggerPopupOpen: () => Promise.reject(new Error('no window')),
    });
    port.fire({ type: 'cat21_accept_bid', id: 'bid-4', payload: { mode: 'autonomous' } });
    await drain(port);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'cat21_accept_bid:result',
      id: 'bid-4',
      payload: {
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: 'bid-read-failed: The orderbook answered HTTP 502',
        },
      },
    });
  });

  it('an autonomous accept_bid waits its turn in the queue behind the call before it', async () => {
    const port = makeFakePort();
    const started: string[] = [];
    const finish: ((value: {
      ok: true;
      value: { kind: 'broadcast'; txid: string; channel: 'mempool' };
    }) => void)[] = [];
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous(request) {
        started.push(request.type);
        return new Promise(resolve => finish.push(resolve));
      },
      resolveAcceptBid: () =>
        Promise.resolve({
          ok: true as const,
          intent: { ...acceptIntent, mode: 'autonomous' as const },
        }),
      triggerPopupOpen: () => Promise.reject(new Error('no window in autonomous mode')),
    });
    port.fire({ type: 'cat21_mint', id: 'first', payload: { ...mintIntent, mode: 'autonomous' } });
    port.fire({
      type: 'cat21_accept_bid',
      id: 'second',
      payload: {
        catId: acceptIntent.expectedCatId,
        expectedCatIds: [acceptIntent.expectedCatId],
        expectedInscriptionIds: [],
        bidSats: 40_000,
        mode: 'autonomous',
      },
    });
    for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0));
    expect(started).toEqual(['cat21_mint']);
    finish[0]({ ok: true, value: { kind: 'broadcast', txid: 'aa', channel: 'mempool' } });
    for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0));
    expect(started).toEqual(['cat21_mint', 'cat21_accept_bid']);
  });

  it('a bid read that never answers ends after the bound, and the queue moves on', async () => {
    vi.useFakeTimers();
    try {
      const port = makeFakePort();
      const runAutonomous = vi.fn(() =>
        Promise.resolve({
          ok: true as const,
          value: { kind: 'broadcast' as const, txid: 'aa', channel: 'mempool' as const },
        })
      );
      attachNativeHostToPopupRelay({
        hello: NO_HELLO,
        port,
        storage: makeFakeStorage(),
        onMessage: makeFakeOnMessage().onMessage,
        readOnlyProbes: throwingProbes(),
        verifyResultBusSender: acceptOwnSpecExt,
        runAutonomous,
        resolveAcceptBid: () => new Promise(() => undefined),
        triggerPopupOpen: () => Promise.reject(new Error('no window in autonomous mode')),
      });
      port.fire({ type: 'cat21_accept_bid', id: 'hung', payload: { mode: 'autonomous' } });
      port.fire({ type: 'cat21_mint', id: 'next', payload: { ...mintIntent, mode: 'autonomous' } });
      await vi.advanceTimersByTimeAsync(119_999);
      expect(runAutonomous).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(port.postMessage).toHaveBeenCalledWith({
        type: 'cat21_accept_bid:result',
        id: 'hung',
        payload: {
          ok: false,
          value: {
            reason: 'broadcast-failed',
            detail:
              'bid-read-failed: the bid could not be read within 120 s; nothing was signed. Try again later.',
          },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(runAutonomous).toHaveBeenCalledWith({
        type: 'cat21_mint',
        payload: { ...mintIntent, mode: 'autonomous' },
        arrivedAt: expect.any(Number),
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the time a call arrived', () => {
  const ARRIVED = 1_700_000_000_000;
  const sent = { ok: true, value: { kind: 'broadcast', txid: 'aa', channel: 'mempool' } } as const;

  beforeEach(() => {
    vi.useFakeTimers({ now: ARRIVED });
    return () => vi.useRealTimers();
  });

  it('is handed to a call that waited in the queue', async () => {
    const port = makeFakePort();
    const first = Promise.withResolvers<typeof sent>();
    const runAutonomous = vi.fn((request: { type: string; arrivedAt: number }) =>
      request.type === 'cat21_mint' ? first.promise : Promise.resolve(sent)
    );
    attachNativeHostToPopupRelay({
      hello: NO_HELLO,
      port,
      storage: makeFakeStorage(),
      onMessage: makeFakeOnMessage().onMessage,
      readOnlyProbes: throwingProbes(),
      verifyResultBusSender: acceptOwnSpecExt,
      runAutonomous,
      resolveAcceptBid: noAcceptBid,
      triggerPopupOpen: () => Promise.reject(new Error('no window in autonomous mode')),
    });
    const payload = { ...mintIntent, mode: 'autonomous' };
    port.fire({ type: 'cat21_mint', id: 'first', payload });
    await vi.advanceTimersByTimeAsync(1_000);
    port.fire({ type: 'cat21_transfer', id: 'second', payload });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(runAutonomous).toHaveBeenCalledTimes(1);
    first.resolve(sent);
    await vi.advanceTimersByTimeAsync(0);
    expect(runAutonomous.mock.calls.map(([{ type, arrivedAt }]) => [type, arrivedAt])).toEqual([
      ['cat21_mint', ARRIVED],
      ['cat21_transfer', ARRIVED + 1_000],
    ]);
  });

  it.each(['autonomous', 'manual'] as const)(
    'is the one before the bid was read, for an accept (%s)',
    async mode => {
      const port = makeFakePort();
      const storage = makeFakeStorage();
      const intent = {
        bidPsbt: 'cHNidP8-bid',
        expectedCatId: 'aa'.repeat(32),
        expectedCatIds: ['aa'.repeat(32)],
        expectedInscriptionIds: [],
        expectedPriceSats: 40_000,
        expectedSellerUtxo: { txid: 'cc'.repeat(32), vout: 1 },
        mode,
      };
      const runAutonomous = vi.fn((_request: { arrivedAt: number }) => Promise.resolve(sent));
      attachNativeHostToPopupRelay({
        hello: NO_HELLO,
        port,
        storage,
        onMessage: makeFakeOnMessage().onMessage,
        readOnlyProbes: throwingProbes(),
        verifyResultBusSender: acceptOwnSpecExt,
        runAutonomous,
        resolveAcceptBid: () =>
          new Promise(resolve => setTimeout(() => resolve({ ok: true, intent }), 20_000)),
        triggerPopupOpen: () => Promise.resolve(),
      });
      port.fire({ type: 'cat21_accept_bid', id: 'bid', payload: { mode } });
      await vi.advanceTimersByTimeAsync(20_000);
      const arrivals =
        mode === 'manual'
          ? Object.values(storage.state)
          : runAutonomous.mock.calls.map(([{ arrivedAt }]) => ({ stashedAt: arrivedAt }));
      expect(arrivals).toEqual([expect.objectContaining({ stashedAt: ARRIVED })]);
    }
  );
});
