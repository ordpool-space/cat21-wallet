import { lockManager } from '@tests/unit/request-window';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';
import { walletIdOf } from '@shared/storage/wallet-of-window';

import {
  REQUEST_STORAGE_TIMEOUT_MS,
  type SessionStorageLike,
  agentAnswerOf,
  cat21ActionForRoute,
  cat21RequestStorageKey,
  claimCat21Outgoing,
  clearCat21Request,
  endOverdueCat21Request,
  endUnsentCat21Request,
  fetchCat21Request,
  routeForCat21IntentType,
  stashCat21Request,
} from './popup-bridge';
import type { Cat21MintIntent } from './types';

/**
 * In-memory storage fake matching the narrow `SessionStorageLike`
 * shape. Mirrors `chrome.storage.session`'s "callback-as-promise"
 * surface. Built fresh per test so each assertion sees a clean state.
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

describe('cat21RequestStorageKey', () => {
  it('formats the key as cat21-request-<id> so a future grep finds every persisted intent', () => {
    expect(cat21RequestStorageKey('abc-123')).toBe('cat21-request-abc-123');
  });
});

describe('agentAnswerOf', () => {
  it('leaves out the code that picks the sentence of the window', () => {
    const value = { reason: 'broadcast-failed' as const, detail: 'nothing was sent' };
    expect(agentAnswerOf({ ok: false, value: { ...value, sendRefusal: 'locked' } })).toEqual({
      ok: false,
      value,
    });
  });
});

describe('stashCat21Request', () => {
  it('writes intent + transport + stashedAt under the cat21RequestStorageKey', async () => {
    const storage = makeFakeStorage();
    const result = await stashCat21Request({
      intent: mintIntent,
      transport: 'mcp-nmh',
      storage,
      generateId: () => 'pinned-id-42',
      now: () => 1_700_000_000_000,
    });

    expect(result.requestId).toBe('pinned-id-42');
    expect(storage.state['cat21-request-pinned-id-42']).toEqual({
      intent: mintIntent,
      transport: 'mcp-nmh',
      walletId: null,
      stashedAt: 1_700_000_000_000,
    });
  });

  it('encodes the request id as the cat21RequestId search param so the popup can read it from URL', async () => {
    const storage = makeFakeStorage();
    const result = await stashCat21Request({
      intent: mintIntent,
      transport: 'mcp-nmh',
      storage,
      generateId: () => 'pinned-id-42',
    });

    expect(result.urlParams.get('cat21RequestId')).toBe('pinned-id-42');
  });

  it('uses crypto.randomUUID by default: the generateId injection is a test seam, not a runtime knob', async () => {
    const storage = makeFakeStorage();
    const spy = vi.spyOn(crypto, 'randomUUID');
    await stashCat21Request({ intent: mintIntent, transport: 'mcp-nmh', storage });
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe('fetchCat21Request', () => {
  it('returns the stashed record verbatim when the key exists (round-trip identity)', async () => {
    const storage = makeFakeStorage();
    await stashCat21Request({
      intent: mintIntent,
      transport: 'popup',
      storage,
      generateId: () => 'round-trip',
      now: () => 1_700_000_000_000,
    });

    const fetched = await fetchCat21Request(storage, 'round-trip');
    expect(fetched).toEqual({
      intent: mintIntent,
      transport: 'popup',
      walletId: null,
      stashedAt: 1_700_000_000_000,
    });
  });

  it('returns null when the request id has no stashed record (eg. wallet restarted between popup-open and popup-load)', async () => {
    const storage = makeFakeStorage();
    const fetched = await fetchCat21Request(storage, 'never-existed');
    expect(fetched).toBeNull();
  });
});

describe('routeForCat21IntentType', () => {
  it.each([
    ['cat21_mint', RouteUrls.Cat21MintConfirm],
    ['cat21_transfer', RouteUrls.Cat21TransferConfirm],
    ['cat21_create_ask', RouteUrls.Cat21CreateAskConfirm],
    ['cat21_accept_bid', RouteUrls.Cat21AcceptBidConfirm],
    ['cat21_place_bid', RouteUrls.Cat21BuyConfirm],
  ] as const)('routes %s → %s', (type, route) => {
    expect(routeForCat21IntentType(type)).toBe(route);
  });
});

describe('cat21ActionForRoute', () => {
  // The popup executes the action its route DECLARES. The route is chosen from
  // the NMH method name (Path 3) or by the action's own page (Path 2), so the
  // inverse must give back exactly the method's action.
  it.each([
    ['cat21_mint', 'mint'],
    ['cat21_transfer', 'transfer'],
    ['cat21_create_ask', 'create_ask'],
    ['cat21_accept_bid', 'accept_bid'],
    ['cat21_place_bid', 'place_bid'],
  ] as const)('the %s route declares %s', (method, action) => {
    expect(cat21ActionForRoute(routeForCat21IntentType(method))).toBe(action);
  });

  it('declares nothing for any other path', () => {
    expect(cat21ActionForRoute('/home')).toBeNull();
    expect(cat21ActionForRoute(`${RouteUrls.Cat21MintConfirm}/extra`)).toBeNull();
  });
});

describe('clearCat21Request', () => {
  it('removes the stashed record so a subsequent fetch returns null', async () => {
    const storage = makeFakeStorage();
    await stashCat21Request({
      intent: mintIntent,
      transport: 'mcp-nmh',
      storage,
      generateId: () => 'to-clear',
    });

    expect(await fetchCat21Request(storage, 'to-clear')).not.toBeNull();
    await clearCat21Request(storage, 'to-clear');
    expect(await fetchCat21Request(storage, 'to-clear')).toBeNull();
  });
});

describe('a request that stayed when its wallet was removed', () => {
  function storeWallet(wallet: string) {
    const stored = { 'persist:root': storedRoot({ wallet }) };
    vi.stubGlobal('chrome', { storage: { local: { get: () => Promise.resolve(stored) } } });
  }
  afterEach(() => vi.unstubAllGlobals());

  it('is there for its own wallet, and not for one that is stored afterwards', async () => {
    const storage = makeFakeStorage();
    storeWallet('one');
    const { requestId } = await stashCat21Request({
      intent: mintIntent,
      transport: 'mcp-nmh',
      storage,
    });
    expect(await fetchCat21Request(storage, requestId)).toMatchObject({
      walletId: walletIdOf(storedRoot({ wallet: 'one' })),
    });
    storeWallet('two');
    expect(await fetchCat21Request(storage, requestId)).toBeNull();
  });

  it('that names no wallet is there for none', async () => {
    const storage = makeFakeStorage();
    storeWallet('two');
    storage.state[cat21RequestStorageKey('old')] = { intent: mintIntent, transport: 'mcp-nmh' };
    expect(await fetchCat21Request(storage, 'old')).toBeNull();
  });
});

describe('what a request sends', () => {
  const TXID = 'ab'.repeat(32);
  const REQUEST_ID = 'to-send';

  beforeEach(() => {
    vi.stubGlobal('navigator', { locks: lockManager() });
    return () => vi.unstubAllGlobals();
  });

  async function stashed() {
    const storage = makeFakeStorage();
    await stashCat21Request({
      intent: mintIntent,
      transport: 'mcp-nmh',
      storage,
      generateId: () => REQUEST_ID,
    });
    return storage;
  }

  it('is stored with it for the first that asks, and stays', async () => {
    const storage = await stashed();
    const claims = [TXID, 'cd'.repeat(32)].map(txid =>
      claimCat21Outgoing(storage, REQUEST_ID, txid)
    );
    expect(await Promise.all(claims)).toEqual(['claimed', 'already-out']);
    expect(await endUnsentCat21Request(storage, REQUEST_ID)).toEqual({ state: 'out', txid: TXID });
    expect(await fetchCat21Request(storage, REQUEST_ID)).toMatchObject({
      intent: mintIntent,
      outgoingTxid: TXID,
    });
  });

  it('is nothing once the request is over', async () => {
    const storage = await stashed();
    expect(await endUnsentCat21Request(storage, REQUEST_ID)).toEqual({ state: 'ended' });
    expect(await claimCat21Outgoing(storage, REQUEST_ID, TXID)).toBe('ended');
    expect(await fetchCat21Request(storage, REQUEST_ID)).toBeNull();
    expect(storage.state).toEqual({
      [cat21RequestStorageKey(REQUEST_ID)]: { isUnsent: true, walletId: null },
    });
    expect(await endUnsentCat21Request(storage, REQUEST_ID)).toEqual({ state: 'unsent' });
    await clearCat21Request(storage, REQUEST_ID);
    expect(await endUnsentCat21Request(storage, REQUEST_ID)).toEqual({ state: 'gone' });
    expect(storage.state).toEqual({});
  });

  it('is nothing once the request is over in a storage that is full', async () => {
    const storage = await stashed();
    storage.set = () => Promise.reject(new Error('Session storage quota exceeded'));
    expect(await endUnsentCat21Request(storage, REQUEST_ID)).toEqual({ state: 'ended' });
    expect(await claimCat21Outgoing(storage, REQUEST_ID, TXID)).toBe('ended');
    expect(storage.state).toEqual({});
  });

  it('stays when the request is to end in the same moment', async () => {
    const storage = await stashed();
    const [claim, end] = await Promise.all([
      claimCat21Outgoing(storage, REQUEST_ID, TXID),
      endUnsentCat21Request(storage, REQUEST_ID),
    ]);
    expect([claim, end]).toEqual(['claimed', { state: 'out', txid: TXID }]);
    expect(storage.state[cat21RequestStorageKey(REQUEST_ID)]).toMatchObject({
      outgoingTxid: TXID,
    });
  });

  describe('while the storage takes its time', () => {
    const noAnswer = 'the storage of the requests did not answer';

    beforeEach(() => {
      vi.useFakeTimers();
      return () => vi.useRealTimers();
    });

    function after<T>(ms: number, give: () => T): Promise<T> {
      return new Promise(resolve => setTimeout(() => resolve(give()), ms));
    }

    it.each([
      ['a read', (storage: SessionStorageLike) => fetchCat21Request(storage, REQUEST_ID)],
      ['a claim', (storage: SessionStorageLike) => claimCat21Outgoing(storage, REQUEST_ID, TXID)],
      ['an end', (storage: SessionStorageLike) => endUnsentCat21Request(storage, REQUEST_ID)],
    ])('%s that gets no answer rejects', async (_name, ask) => {
      const storage = { ...(await stashed()), get: () => new Promise<never>(() => undefined) };
      const rejects = expect(ask(storage)).rejects.toThrow(noAnswer);
      await vi.advanceTimersByTimeAsync(REQUEST_STORAGE_TIMEOUT_MS);
      await rejects;
    });

    it('a claim its window has given up on is not stored any more', async () => {
      const storage = await stashed();
      const { get } = storage;
      const most = REQUEST_STORAGE_TIMEOUT_MS - 500;
      storage.get = keys => after(most, () => get(keys)).then(found => found);
      // Another window has its turn first.
      void navigator.locks.request(cat21RequestStorageKey(REQUEST_ID), () =>
        after(most, () => undefined)
      );
      const rejects = expect(claimCat21Outgoing(storage, REQUEST_ID, TXID)).rejects.toThrow(
        noAnswer
      );
      await vi.advanceTimersByTimeAsync(2 * REQUEST_STORAGE_TIMEOUT_MS);
      await rejects;
      const key = cat21RequestStorageKey(REQUEST_ID);
      expect(storage.state[key]).toMatchObject({ intent: mintIntent });
      expect(storage.state[key]).not.toHaveProperty('outgoingTxid');
    });
  });
});

describe("the end of an agent's request", () => {
  const ARRIVED = 1_700_000_000_000;
  const TXID = 'ab'.repeat(32);
  const ID = 'to-end';
  const KEY = cat21RequestStorageKey(ID);

  beforeEach(() => {
    vi.stubGlobal('navigator', { locks: lockManager() });
    vi.useFakeTimers({ now: ARRIVED, toFake: ['Date'] });
    return () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    };
  });

  async function stashed(transport: 'mcp-nmh' | 'popup' = 'mcp-nmh') {
    const storage = makeFakeStorage();
    await stashCat21Request({ intent: mintIntent, transport, storage, generateId: () => ID });
    return storage;
  }

  it('is 50 seconds after its call arrived: no window gets it any more, and it claims nothing', async () => {
    const storage = await stashed();
    vi.setSystemTime(ARRIVED + 49_999);
    expect(await fetchCat21Request(storage, ID)).toMatchObject({ stashedAt: ARRIVED });
    vi.setSystemTime(ARRIVED + 50_000);
    expect(await fetchCat21Request(storage, ID)).toBeNull();
    expect(await claimCat21Outgoing(storage, ID, TXID)).toBe('ended');
    expect(storage.state[KEY]).not.toHaveProperty('outgoingTxid');
  });

  it('is none for a request of a person, and none for one that names no time', async () => {
    const ofAPerson = await stashed('popup');
    const untimed = makeFakeStorage();
    untimed.state[KEY] = { intent: mintIntent, transport: 'mcp-nmh', walletId: null };
    vi.setSystemTime(ARRIVED + 500_000);
    for (const storage of [ofAPerson, untimed]) {
      expect(await endOverdueCat21Request(storage, ID)).toBe(false);
      expect(await fetchCat21Request(storage, ID)).toMatchObject({ intent: mintIntent });
      expect(await claimCat21Outgoing(storage, ID, TXID)).toBe('claimed');
    }
  });

  it.each([TXID, null])('is none once something may have left (%s)', async txid => {
    const storage = await stashed();
    expect(await claimCat21Outgoing(storage, ID, txid)).toBe('claimed');
    vi.setSystemTime(ARRIVED + 500_000);
    expect(await endOverdueCat21Request(storage, ID)).toBe(false);
    expect(await fetchCat21Request(storage, ID)).toMatchObject({ outgoingTxid: txid });
  });

  it('marks it as unsent for a window that finds it over, and says so again after that', async () => {
    const storage = await stashed();
    vi.setSystemTime(ARRIVED + 50_000);
    expect(await endOverdueCat21Request(storage, ID)).toBe(true);
    expect(storage.state).toEqual({ [KEY]: { isUnsent: true, walletId: null } });
    expect(await endOverdueCat21Request(storage, ID)).toBe(true);
  });

  it('is not told of one that is gone or still runs', async () => {
    const storage = await stashed();
    vi.setSystemTime(ARRIVED + 49_999);
    expect(await endOverdueCat21Request(storage, ID)).toBe(false);
    expect(storage.state[KEY]).toMatchObject({ intent: mintIntent });
    expect(await endOverdueCat21Request(makeFakeStorage(), ID)).toBe(false);
  });
});
