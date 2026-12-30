import { hex } from '@scure/base';
import { onBuiltIn } from '@tests/unit/sent-on';
import { spendersNotAsked } from '@tests/unit/spenders-not-asked';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import type { TriesToScript } from '@shared/cat21/own-send-lines';
import type { SendOrder } from '@shared/cat21/send-order';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import { type SentOn, lockTimeOf, payoutsOf, spendOf } from '@shared/cat21/spent-outpoints';
import { OWN_SENDS_KEY as KEY, SEND_AGAIN_KEY } from '@shared/storage/own-sends-keys';

import { createOneAtATime } from './one-at-a-time';
import type { CoinSpend, TransactionQuestion, Whereabouts } from './outspend-read';
import { createOwnSends } from './own-sends';
import type { NetworkTransaction } from './same-payment';
import { createSendTransaction } from './send-transaction';
import { RELEASE_MS, SECOND_LOOK_MS, createSpentCoins } from './spent-coins';

const ACCOUNT = 'aabbccdd:0';
const OWNER = { accountId: ACCOUNT, network: NetworkIds.mainnet };
const ALICE = `0014${'a1'.repeat(20)}`;
const BOB = `0014${'b0'.repeat(20)}`;
const CHANGE = `0014${'cc'.repeat(20)}`;
const UNLOCK = 'unlock-1';

function output(script: string, sats: number) {
  const value = new Uint8Array(8);
  new DataView(value.buffer).setUint32(0, sats, true);
  return `${hex.encode(value)}${hex.encode(new Uint8Array([script.length / 2]))}${script}`;
}

/** A signed legacy transaction that spends output 5 of `parent`, pays `sats` to `script` and has change. */
function rawTx(script: string, sats: number, parent = '11'): string {
  const outputs = output(script, sats) + output(CHANGE, 700);
  return `0200000001${parent.repeat(32)}050000000151ffffffff02${outputs}${'00'.repeat(4)}`;
}
/** The same transaction as the network tells it; its coins are of the change address. */
function onNetwork(raw: string, changes: Partial<NetworkTransaction> = {}): NetworkTransaction {
  const { outpoints } = spendOf(raw);
  return {
    lockTime: lockTimeOf(raw),
    outpoints,
    inputScripts: outpoints.map(() => CHANGE),
    payouts: payoutsOf(raw),
    ...changes,
  };
}
const TO_ALICE = rawTx(ALICE, 1_000);
const TO_BOB = rawTx(BOB, 1_000, '22');

function order(raw: string, changes: Partial<SendOrder> = {}): SendOrder {
  return {
    rawTx: raw,
    accountId: ACCOUNT,
    isAccountNamedByRequest: false,
    unlockId: UNLOCK,
    walletId: 'this wallet',
    networkId: NetworkIds.mainnet,
    isNetworkNamedBySite: false,
    replacedTxid: null,
    ...changes,
  };
}

/** One browser session with the real notes, records and sending; the network is made up. */
function browserSession() {
  const items = new Map<string, unknown>();
  const storage = { isFull: false };
  const unlock: { id: string | null } = { id: UNLOCK };
  const area = {
    get: (key: string) => Promise.resolve(items.has(key) ? { [key]: items.get(key) } : {}),
    set: vi.fn((entries: Record<string, unknown>) => {
      if (storage.isFull) return Promise.reject(new Error('QUOTA_BYTES'));
      for (const [key, value] of Object.entries(entries)) items.set(key, structuredClone(value));
      return Promise.resolve();
    }),
  };
  const inTurn = createOneAtATime();
  const readSpend = vi.fn(() => Promise.resolve<CoinSpend>('unspent'));
  const coins = createSpentCoins({
    area,
    inTurn,
    now: () => Date.now(),
    readSpend,
    ...spendersNotAsked,
  });
  const readWhereabouts = vi.fn((_sentOn: SentOn, _question: TransactionQuestion) =>
    Promise.resolve<Whereabouts>({ is: 'unknown', isReplacedKnown: false })
  );
  const readTransaction = vi.fn((_sentOn: SentOn, _txid: string) =>
    Promise.reject<NetworkTransaction>(new Error('tx: HTTP 404'))
  );
  const ownSends = createOwnSends({
    area,
    inTurn,
    now: () => Date.now(),
    coins,
    readWhereabouts,
    readTransaction,
    readUnlockId: () => Promise.resolve(unlock.id),
  });
  const post = vi.fn((_url: string, raw: string) =>
    Promise.resolve(new Response(spendOf(raw).txid))
  );
  const send = createSendTransaction({
    coins,
    ownSends,
    networkOf: id =>
      Promise.resolve(Object.values(defaultNetworksKeyedById).find(network => network.id === id)),
    conditions: [],
    post,
    keepSent: () => Promise.resolve(),
  });
  /** Sends `raw`, and the connection breaks before an answer. */
  async function sendUnclear(raw: string, changes: Partial<SendOrder> = {}) {
    post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(send(order(raw, changes))).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    return spendOf(raw).txid;
  }
  /** The two answers that free the coins. */
  async function letCoinsGoFree() {
    vi.advanceTimersByTime(RELEASE_MS);
    await ownSends.linesOf(OWNER);
    vi.advanceTimersByTime(SECOND_LOOK_MS);
    await ownSends.linesOf(OWNER);
  }
  return {
    area,
    coins,
    items,
    letCoinsGoFree,
    ownSends,
    post,
    readTransaction,
    readSpend,
    readWhereabouts,
    send,
    sendUnclear,
    storage,
    unlock,
  };
}

const START = Date.parse('2026-12-24T12:00:00Z');
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a record goes with the notes of the coins', () => {
  it('in the one call that writes them, before the request leaves', async () => {
    const { area, post, send } = browserSession();
    post.mockImplementationOnce(() => {
      expect(area.set).toHaveBeenCalledTimes(1);
      expect(area.set.mock.calls[0][0]).toEqual({
        'cat21:spent-coins': expect.anything(),
        [KEY]: {
          walletId: 'this wallet',
          sends: [
            expect.objectContaining({
              txid: spendOf(TO_ALICE).txid,
              payouts: [
                { script: ALICE, sats: 1_000 },
                { script: CHANGE, sats: 700 },
              ],
              outcome: { is: 'open' },
            }),
          ],
        },
      });
      return Promise.resolve(new Response(spendOf(TO_ALICE).txid));
    });
    await send(order(TO_ALICE));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('and when that call fails nothing is sent and neither stays', async () => {
    const { items, post, send, storage } = browserSession();
    storage.isFull = true;
    await expect(send(order(TO_ALICE))).rejects.toMatchObject({ reason: 'spent-coins-unreadable' });
    expect(post).not.toHaveBeenCalled();
    expect(items.size).toBe(0);
  });

  it('records that cannot be read: nothing is sent', async () => {
    const { items, post, send } = browserSession();
    items.set(KEY, { walletId: 'this wallet', sends: [{ txid: 'no txid' }] });
    await expect(send(order(TO_ALICE))).rejects.toMatchObject({ reason: 'spent-coins-unreadable' });
    expect(post).not.toHaveBeenCalled();
    expect(items.has('cat21:spent-coins')).toBe(false);
  });

  it('they are of one Secret Key: the first of another one begins them anew', async () => {
    const { ownSends, sendUnclear } = browserSession();
    const first = await sendUnclear(TO_ALICE);
    const second = await sendUnclear(TO_BOB);
    const lines = await ownSends.linesOf(OWNER);
    expect(new Set(lines.map(({ txid }) => txid))).toEqual(new Set([first, second]));
    const other = { ...OWNER, accountId: 'bbccddee:0' };
    const next = await sendUnclear(rawTx(BOB, 900, '33'), {
      accountId: other.accountId,
      walletId: 'the next wallet',
    });
    expect((await ownSends.linesOf(other)).map(({ txid }) => txid)).toEqual([next]);
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
  });

  it('they stay with the same Secret Key when a new password renames its wallet', async () => {
    const { ownSends, sendUnclear } = browserSession();
    const first = await sendUnclear(TO_ALICE);
    const next = await sendUnclear(TO_BOB, { walletId: 'the name with the new password' });
    const lines = await ownSends.linesOf(OWNER);
    expect(new Set(lines.map(({ txid }) => txid))).toEqual(new Set([first, next]));
  });

  it('a wallet that went while the network was asked leaves nothing behind', async () => {
    const { items, ownSends, readWhereabouts, sendUnclear } = browserSession();
    await sendUnclear(TO_ALICE);
    readWhereabouts.mockImplementationOnce(() => {
      items.delete(KEY);
      return Promise.resolve({ is: 'known' });
    });
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
    expect(items.has(KEY)).toBe(false);
  });

  it('both are again what they were when the last look refuses', async () => {
    const { items, ownSends, post, send } = browserSession();
    const refused = send(order(TO_ALICE), {
      alsoStore: { 'a-request': 'sending' },
      lastLook: () => Promise.reject(new SendRefusedError('locked')),
    });
    await expect(refused).rejects.toMatchObject({ reason: 'locked' });
    expect(post).not.toHaveBeenCalled();
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
    // What the caller stored with them stays.
    expect(items.get('a-request')).toBe('sending');
  });
});

describe('the line on Home', () => {
  it('says that a transaction is being sent, and is gone once it is', async () => {
    const { ownSends, post, readWhereabouts, send } = browserSession();
    const answer = Promise.withResolvers<Response>();
    const asked = Promise.withResolvers<void>();
    post.mockImplementationOnce(() => {
      asked.resolve();
      return answer.promise;
    });
    const sending = send(order(TO_ALICE));
    await asked.promise;
    expect(await ownSends.linesOf(OWNER)).toEqual([
      { state: 'sending', txid: spendOf(TO_ALICE).txid, at: START },
    ]);
    expect(readWhereabouts).not.toHaveBeenCalled();
    answer.resolve(new Response(spendOf(TO_ALICE).txid));
    await sending;
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
  });

  it('is not there for a transaction the server turned down', async () => {
    const { ownSends, post, send } = browserSession();
    post.mockResolvedValueOnce(
      new Response('sendrawtransaction RPC error: {"code":-26,"message":"dust"}', { status: 400 })
    );
    await expect(send(order(TO_ALICE))).rejects.toThrow('dust');
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
  });

  it('stays when only the second try was turned down', async () => {
    const { ownSends, post, send, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    post.mockResolvedValueOnce(
      new Response('sendrawtransaction RPC error: {"code":-26,"message":"dust"}', { status: 400 })
    );
    await expect(send(order(TO_ALICE))).rejects.toThrow();
    expect(await ownSends.triesTo(OWNER, ALICE)).toEqual({ open: [txid], ended: [] });
  });

  it('stays when a try with the free coins was turned down, and a new send still hears of it', async () => {
    const { letCoinsGoFree, ownSends, post, send, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    await letCoinsGoFree();
    post.mockResolvedValueOnce(
      new Response('sendrawtransaction RPC error: {"code":-26,"message":"dust"}', { status: 400 })
    );
    await expect(send(order(TO_ALICE))).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect(await ownSends.linesOf(OWNER)).toMatchObject([{ state: 'freed', txid }]);
    expect(await ownSends.triesTo(OWNER, ALICE)).toEqual({ open: [txid], ended: [] });
  });

  it('counts the minutes until the coins may be free, and offers the same transaction', async () => {
    const { ownSends, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    const line = { state: 'unclear', txid, at: START, canSendAgain: true, isFirstWaiting: false };
    expect(await ownSends.linesOf(OWNER)).toEqual([{ ...line, minutes: 11 }]);
    vi.advanceTimersByTime(RELEASE_MS - 30_000);
    expect(await ownSends.linesOf(OWNER)).toEqual([{ ...line, minutes: 2 }]);
    vi.advanceTimersByTime(30_000);
    expect(await ownSends.linesOf(OWNER)).toEqual([{ ...line, minutes: 1 }]);
  });

  it('has no minutes when the network does not answer, and stays', async () => {
    const { ownSends, readWhereabouts, sendUnclear } = browserSession();
    await sendUnclear(TO_ALICE);
    readWhereabouts.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await ownSends.linesOf(OWNER)).toMatchObject([{ state: 'unclear', minutes: null }]);
  });

  it('is over for good once the network knows the transaction', async () => {
    const { items, ownSends, readWhereabouts, sendUnclear } = browserSession();
    await sendUnclear(TO_ALICE);
    readWhereabouts.mockResolvedValueOnce({ is: 'known' });
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
    expect(readWhereabouts).toHaveBeenCalledTimes(1);
    expect(items.get(KEY)).toMatchObject({ sends: [{ outcome: { is: 'sent' }, payouts: [] }] });
    expect(items.get(SEND_AGAIN_KEY)).toBeNull();
  });

  it('an early look frees no coin', async () => {
    const { coins, ownSends, readSpend, sendUnclear } = browserSession();
    await sendUnclear(TO_ALICE);
    vi.advanceTimersByTime(RELEASE_MS - 1);
    await ownSends.linesOf(OWNER);
    expect(readSpend).not.toHaveBeenCalled();
    const [coin] = spendOf(TO_ALICE).outpoints;
    expect((await coins.touchedAmong([coin])).held).toEqual(new Map([[coin, 'unclear']]));
  });

  it('says that the coins are free only after the two answers that free them', async () => {
    const { items, letCoinsGoFree, ownSends, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    await ownSends.close(OWNER, txid);
    expect(await ownSends.linesOf(OWNER)).toMatchObject([{ state: 'unclear' }]);
    await letCoinsGoFree();
    expect(await ownSends.linesOf(OWNER)).toEqual([{ state: 'freed', txid, at: START }]);
    expect(items.get(SEND_AGAIN_KEY)).toBeNull();
    await ownSends.close(OWNER, txid);
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
  });

  it('goes when a new transaction takes the free coins', async () => {
    const { letCoinsGoFree, ownSends, send, sendUnclear } = browserSession();
    await sendUnclear(TO_ALICE);
    await letCoinsGoFree();
    await send(order(rawTx(BOB, 1_000)));
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
  });

  it('is only for its own account and network, newest first', async () => {
    const { ownSends, sendUnclear } = browserSession();
    const first = await sendUnclear(TO_ALICE);
    vi.advanceTimersByTime(1);
    const second = await sendUnclear(TO_BOB);
    expect((await ownSends.linesOf(OWNER)).map(({ txid }) => txid)).toEqual([second, first]);
    expect(await ownSends.linesOf({ ...OWNER, accountId: 'aabbccdd:1' })).toEqual([]);
    expect(await ownSends.linesOf({ ...OWNER, network: NetworkIds.testnet4 })).toEqual([]);
  });

  it('asks the network once for two windows that ask together', async () => {
    const { ownSends, readWhereabouts, sendUnclear } = browserSession();
    await sendUnclear(TO_ALICE);
    await Promise.all([ownSends.linesOf(OWNER), ownSends.linesOf(OWNER)]);
    expect(readWhereabouts).toHaveBeenCalledTimes(1);
  });

  it('rejects when the records cannot be read', async () => {
    const { items, ownSends } = browserSession();
    items.set(KEY, 'something else');
    await expect(ownSends.linesOf(OWNER)).rejects.toThrow('own-sends-unreadable');
  });
});

describe('a higher fee', () => {
  const HIGHER = rawTx(ALICE, 900);

  it('stays open while the network knows only the first transaction', async () => {
    const { ownSends, readWhereabouts, send, sendUnclear } = browserSession();
    const first = await send(order(TO_ALICE));
    const txid = await sendUnclear(HIGHER, { replacedTxid: first });
    readWhereabouts.mockResolvedValue({ is: 'unknown', isReplacedKnown: true });
    expect(await ownSends.linesOf(OWNER)).toMatchObject([
      { state: 'unclear', txid, isFirstWaiting: true },
    ]);
    expect(readWhereabouts.mock.calls[0][1]).toMatchObject({ txid, replacedTxid: first });
  });

  it('takes the first one away from "Send again" as it leaves', async () => {
    const { items, post, send, sendUnclear } = browserSession();
    const replacedTxid = await sendUnclear(TO_ALICE);
    expect(items.get(SEND_AGAIN_KEY)).toMatchObject({ txid: replacedTxid });
    const kept: unknown[] = [];
    post.mockImplementationOnce((_url, raw) => {
      kept.push(items.get(SEND_AGAIN_KEY));
      return Promise.resolve(new Response(spendOf(raw).txid));
    });
    await send(order(HIGHER, { replacedTxid }));
    expect(kept).toEqual([null]);
  });

  it('is over once the first one is in a block, and does not count as sent itself', async () => {
    const { ownSends, readTransaction, readWhereabouts, send, sendUnclear } = browserSession();
    const first = await send(order(TO_ALICE));
    const txid = await sendUnclear(HIGHER, { replacedTxid: first });
    readWhereabouts.mockResolvedValue({ is: 'overtaken', by: first });
    readTransaction.mockResolvedValue(onNetwork(TO_ALICE));
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
    expect((await ownSends.triesTo(OWNER, ALICE)).ended).toContainEqual({
      txid,
      became: 'never',
      by: first,
    });
  });
});

describe('sending the same transaction again', () => {
  it('a window that hears of the change reads that the try is over', async () => {
    const { area, ownSends, post, send } = browserSession();
    const store = area.set.getMockImplementation();
    const seen: string[][] = [];
    area.set.mockImplementation(async entries => {
      await store?.(entries);
      if (post.mock.calls.length === 0 || !Object.hasOwn(entries, KEY)) return;
      // Asked as the change is told, answered once the queue is free.
      seen.push([]);
      void ownSends.linesOf(OWNER).then(lines => seen[0].push(...lines.map(line => line.state)));
    });
    post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(send(order(TO_ALICE))).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    await vi.waitFor(() => expect(seen).toEqual([['unclear']]));
  });

  it('uses the whole order it was sent with', async () => {
    const { ownSends, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    expect(await ownSends.orderToSendAgain(OWNER, txid)).toEqual(order(TO_ALICE));
  });

  it('is there for the newest one only', async () => {
    const { ownSends, sendUnclear } = browserSession();
    const first = await sendUnclear(TO_ALICE);
    vi.advanceTimersByTime(1);
    await sendUnclear(TO_BOB);
    expect(await ownSends.orderToSendAgain(OWNER, first)).toBeNull();
    expect(await ownSends.linesOf(OWNER)).toMatchObject([
      { canSendAgain: true },
      { canSendAgain: false },
    ]);
  });

  it.each([
    ['another account', { ...OWNER, accountId: 'aabbccdd:1' }],
    ['another network', { ...OWNER, network: NetworkIds.testnet4 }],
  ])('is not there for %s', async (_label, owner) => {
    const { ownSends, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    expect(await ownSends.orderToSendAgain(owner, txid)).toBeNull();
  });

  it('is not there after another unlock', async () => {
    const { ownSends, sendUnclear, unlock } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    unlock.id = 'unlock-2';
    expect(await ownSends.orderToSendAgain(OWNER, txid)).toBeNull();
    expect(await ownSends.linesOf(OWNER)).toMatchObject([{ canSendAgain: false }]);
  });

  it('is not kept when the wallet was locked before the answer came', async () => {
    const { items, post, send, unlock } = browserSession();
    post.mockImplementationOnce(() => {
      unlock.id = null;
      return Promise.reject(new TypeError('Failed to fetch'));
    });
    await expect(send(order(TO_ALICE))).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect(items.get(SEND_AGAIN_KEY)).toBeNull();
  });
});

describe('earlier sends to a script', () => {
  it('stay open after the coins are free and the line is closed', async () => {
    const { letCoinsGoFree, ownSends, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    await letCoinsGoFree();
    await ownSends.close(OWNER, txid);
    expect(await ownSends.triesTo(OWNER, ALICE)).toEqual({ open: [txid], ended: [] });
    expect(await ownSends.triesTo(OWNER, BOB)).toEqual({ open: [], ended: [] });
  });

  it('count with any amount, newest first', async () => {
    const { ownSends, sendUnclear } = browserSession();
    const first = await sendUnclear(TO_ALICE);
    vi.advanceTimersByTime(1);
    const second = await sendUnclear(rawTx(ALICE, 5, '33'));
    expect((await ownSends.triesTo(OWNER, ALICE)).open).toEqual([second, first]);
  });

  it('three in a row that were surely sent leave nothing open', async () => {
    const { ownSends, send } = browserSession();
    for (const parent of ['31', '32', '33']) {
      await send(order(rawTx(ALICE, 546, parent)));
      expect((await ownSends.triesTo(OWNER, ALICE)).open).toEqual([]);
      expect(await ownSends.linesOf(OWNER)).toEqual([]);
    }
    expect((await ownSends.triesTo(OWNER, ALICE)).ended).toHaveLength(3);
  });

  it('count for each of several recipients', async () => {
    const { ownSends, sendUnclear } = browserSession();
    const outputs = output(ALICE, 1_000) + output(BOB, 2_000) + output(CHANGE, 700);
    const txid = await sendUnclear(
      `0200000001${'44'.repeat(32)}050000000151ffffffff03${outputs}${'00'.repeat(4)}`
    );
    expect((await ownSends.triesTo(OWNER, ALICE)).open).toEqual([txid]);
    expect((await ownSends.triesTo(OWNER, BOB)).open).toEqual([txid]);
  });

  it('are sent once the network knows them', async () => {
    const { ownSends, readWhereabouts, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    readWhereabouts.mockResolvedValue({ is: 'known' });
    expect(await ownSends.triesTo(OWNER, ALICE)).toEqual({
      open: [],
      ended: [{ txid, became: 'sent', by: null }],
    });
  });

  const OTHER_TXID = 'ee'.repeat(32);

  it.each<[string, NetworkTransaction, 'sent' | 'never']>([
    [
      'and pays the same for a higher fee: sent',
      onNetwork(TO_ALICE, {
        payouts: [
          { script: ALICE, sats: 1_000 },
          { script: CHANGE, sats: 200 },
        ],
      }),
      'sent',
    ],
    [
      'and pays the same recipient another amount: it can never go through',
      onNetwork(rawTx(ALICE, 900)),
      'never',
    ],
    ['and pays somebody else: it can never go through', onNetwork(rawTx(BOB, 1_000)), 'never'],
  ])('a block holds another one with its coin %s', async (_label, other, became) => {
    const { ownSends, readTransaction, readWhereabouts, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    readWhereabouts.mockResolvedValue({ is: 'overtaken', by: OTHER_TXID });
    readTransaction.mockResolvedValue(other);
    expect(await ownSends.triesTo(OWNER, ALICE)).toEqual({
      open: [],
      ended: [{ txid, became, by: OTHER_TXID }],
    });
    expect(readTransaction).toHaveBeenCalledWith(onBuiltIn(NetworkIds.mainnet).sentOn, OTHER_TXID);
  });

  it('a block holds another one that cannot be read: it stays open, Home says nothing', async () => {
    const { ownSends, readTransaction, readWhereabouts, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    readWhereabouts.mockResolvedValue({ is: 'overtaken', by: OTHER_TXID });
    readTransaction.mockRejectedValue(new Error('tx: HTTP 502'));
    expect(await ownSends.triesTo(OWNER, ALICE)).toEqual({ open: [txid], ended: [] });
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
  });
});

describe('earlier sends that hold up a mint of an agent', () => {
  const FIRST = rawTx(ALICE, 546, '41');
  const NEXT = rawTx(ALICE, 546, '42');
  const OTHER = rawTx(ALICE, 546, '43');
  const REFUSAL = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}';

  function recordsIn(items: Map<string, unknown>): object[] {
    const stored = items.get(KEY);
    if (typeof stored !== 'object' || stored === null || !('sends' in stored)) {
      throw new Error('no records are stored');
    }
    if (!Array.isArray(stored.sends)) throw new Error('no records are stored');
    return stored.sends;
  }

  it('do so while their outcome is open, also when nothing shows on Home', async () => {
    const { letCoinsGoFree, ownSends, readWhereabouts, sendUnclear } = browserSession();
    expect(await ownSends.holdingUpAgent(OWNER, ALICE)).toEqual([]);
    expect(readWhereabouts).not.toHaveBeenCalled();
    const first = await sendUnclear(FIRST);
    await letCoinsGoFree();
    await ownSends.close(OWNER, first);
    expect(await ownSends.holdingUpAgent(OWNER, ALICE)).toEqual([first]);
    expect(await ownSends.holdingUpAgentNow(OWNER, ALICE)).toEqual([first]);
    expect(await ownSends.holdingUpAgent(OWNER, BOB)).toEqual([]);
  });

  it('no longer do once a person who was told of them has minted there', async () => {
    const { ownSends, send, sendUnclear } = browserSession();
    const first = await sendUnclear(FIRST);
    await send(order(NEXT, { knownTries: [first] }));
    expect(await ownSends.holdingUpAgent(OWNER, ALICE)).toEqual([]);
    expect(await ownSends.holdingUpAgentNow(OWNER, ALICE)).toEqual([]);
    // A person is told of it as before.
    expect((await ownSends.triesTo(OWNER, ALICE)).open).toEqual([first]);
  });

  it('do so with that mint while its own outcome is open, and no longer once it is known', async () => {
    const { ownSends, readWhereabouts, sendUnclear } = browserSession();
    const first = await sendUnclear(FIRST);
    vi.advanceTimersByTime(1);
    const next = await sendUnclear(NEXT, { knownTries: [first] });
    expect(await ownSends.holdingUpAgent(OWNER, ALICE)).toEqual([next, first]);
    readWhereabouts.mockImplementation((_sentOn, { txid }) =>
      Promise.resolve(txid === next ? { is: 'known' } : { is: 'unknown', isReplacedKnown: false })
    );
    vi.advanceTimersByTime(60_000);
    expect(await ownSends.holdingUpAgent(OWNER, ALICE)).toEqual([]);
  });

  it('do so after a mint the node surely refused', async () => {
    const { ownSends, post, send, sendUnclear } = browserSession();
    const first = await sendUnclear(FIRST);
    post.mockResolvedValueOnce(new Response(REFUSAL, { status: 400 }));
    await expect(send(order(NEXT, { knownTries: [first] }))).rejects.toThrow();
    expect(await ownSends.holdingUpAgent(OWNER, ALICE)).toEqual([first]);
  });

  it('do so when the person was not told of them', async () => {
    const { ownSends, send, sendUnclear } = browserSession();
    const first = await sendUnclear(FIRST);
    // It comes in between the notice and the click.
    const other = await sendUnclear(OTHER);
    await send(order(NEXT, { knownTries: [first] }));
    expect(await ownSends.holdingUpAgent(OWNER, ALICE)).toEqual([other]);
  });

  it('do so when a person paid there without a word about them', async () => {
    const { ownSends, send, sendUnclear } = browserSession();
    const first = await sendUnclear(FIRST);
    await send(order(NEXT));
    expect(await ownSends.holdingUpAgent(OWNER, ALICE)).toEqual([first]);
  });

  it.each<[string, string, Partial<SendOrder>, typeof OWNER, string]>([
    ['account', FIRST, { accountId: 'aabbccdd:1' }, { ...OWNER, accountId: 'aabbccdd:1' }, ALICE],
    [
      'network',
      FIRST,
      { networkId: NetworkIds.testnet4 },
      { ...OWNER, network: NetworkIds.testnet4 },
      ALICE,
    ],
    ['recipient', rawTx(BOB, 546, '41'), {}, OWNER, BOB],
  ])(
    'do so when they are of another %s, and the mint goes out',
    async (_label, raw, changes, owner, script) => {
      const { ownSends, post, send, sendUnclear } = browserSession();
      const elsewhere = await sendUnclear(raw, changes);
      await send(order(NEXT, { knownTries: [elsewhere] }));
      expect(post).toHaveBeenCalledTimes(2);
      expect(await ownSends.holdingUpAgent(owner, script)).toEqual([elsewhere]);
    }
  );

  it('are named in the record of the mint until its outcome is known', async () => {
    const { items, send, sendUnclear } = browserSession();
    const first = await sendUnclear(FIRST);
    const next = await sendUnclear(NEXT, { knownTries: [first] });
    function named() {
      return recordsIn(items).filter(record => 'knownTries' in record);
    }
    expect(named()).toEqual([expect.objectContaining({ txid: next, knownTries: [first] })]);
    await send(order(NEXT, { knownTries: [first] }));
    expect(named()).toEqual([]);
  });

  it.each([[['not a txid']], ['ef'.repeat(32)]])(
    'are not told when a record names %j as known',
    async knownTries => {
      const { items, ownSends, sendUnclear } = browserSession();
      await sendUnclear(FIRST);
      const sends = recordsIn(items).map(record => ({ ...record, knownTries }));
      items.set(KEY, { walletId: 'this wallet', sends });
      await expect(ownSends.holdingUpAgent(OWNER, ALICE)).rejects.toThrow('own-sends-unreadable');
    }
  );

  it('are not told when the records cannot be read', async () => {
    const { items, ownSends } = browserSession();
    items.set(KEY, 'unreadable');
    await expect(ownSends.holdingUpAgent(OWNER, ALICE)).rejects.toThrow('own-sends-unreadable');
    await expect(ownSends.holdingUpAgentNow(OWNER, ALICE)).rejects.toThrow('own-sends-unreadable');
  });
});

describe('what became of transactions', () => {
  it('names the one that took its place, once a block holds that', async () => {
    const { ownSends, readTransaction, readWhereabouts, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    const by = spendOf(rawTx(BOB, 1_000)).txid;
    // Another one that waits has not decided anything.
    readWhereabouts.mockResolvedValue({ is: 'unknown', isReplacedKnown: true });
    expect((await ownSends.triesTo(OWNER, ALICE)).ended).toEqual([]);
    readWhereabouts.mockResolvedValue({ is: 'overtaken', by });
    readTransaction.mockResolvedValue(onNetwork(rawTx(BOB, 1_000)));
    expect((await ownSends.triesTo(OWNER, ALICE)).ended).toEqual([{ txid, became: 'never', by }]);
  });

  it('a closed line decides nothing', async () => {
    const { letCoinsGoFree, ownSends, sendUnclear } = browserSession();
    const txid = await sendUnclear(TO_ALICE);
    await letCoinsGoFree();
    await ownSends.close(OWNER, txid);
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
    expect(await ownSends.triesTo(OWNER, ALICE)).toEqual({ open: [txid], ended: [] });
  });

  it('rejects when the records cannot be read', async () => {
    const { items, ownSends } = browserSession();
    items.set(KEY, 'something else');
    await expect(ownSends.triesTo(OWNER, ALICE)).rejects.toThrow();
  });
});

describe('the wallet is locked while a transaction is on its way', () => {
  const { txid } = spendOf(TO_ALICE);
  const line = expect.objectContaining({ state: 'unclear', txid, canSendAgain: false });

  it.each<[string, () => Promise<Response>, unknown[], TriesToScript]>([
    [
      'sent',
      () => Promise.resolve(new Response(txid)),
      [],
      { open: [], ended: [{ txid, became: 'sent', by: null }] },
    ],
    [
      'turned down',
      () => Promise.resolve(new Response('dust', { status: 400 })),
      [],
      { open: [], ended: [] },
    ],
    [
      'not known',
      () => Promise.reject(new TypeError('Failed to fetch')),
      [line],
      { open: [txid], ended: [] },
    ],
  ])(
    'and comes back as %s: after the unlock the wallet says what is open',
    async (_, answer, onHome, toAlice) => {
      const { ownSends, post, send, unlock } = browserSession();
      const asked = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<Response>();
      post.mockImplementationOnce(() => {
        asked.resolve();
        return answered.promise;
      });
      const sending = send(order(TO_ALICE)).catch(() => undefined);
      await asked.promise;
      unlock.id = null;
      answered.resolve(answer());
      await sending;
      unlock.id = 'unlock-2';
      expect(await ownSends.linesOf(OWNER)).toEqual(onHome);
      expect(await ownSends.triesTo(OWNER, ALICE)).toEqual(toAlice);
    }
  );
});
