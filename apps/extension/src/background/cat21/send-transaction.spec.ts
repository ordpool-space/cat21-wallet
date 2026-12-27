import { hex } from '@scure/base';
import { onBuiltIn } from '@tests/unit/sent-on';
import { spendersNotAsked } from '@tests/unit/spenders-not-asked';
import { BroadcastNotSentError, BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import type { SendOrder } from '@shared/cat21/send-order';
import { SEND_REFUSALS, SendRefusedError } from '@shared/cat21/send-refusals';
import { UNCONFIRMED_ASK_MS } from '@shared/cat21/spent-coin-refusals';
import { type SentOn, type SpendAttempt, spendOf } from '@shared/cat21/spent-outpoints';

import { createOneAtATime } from './one-at-a-time';
import {
  type CoinQuestion,
  type CoinSpend,
  OUTSPEND_TIMEOUT_MS,
  readCoinSpend,
} from './outspend-read';
import { createOwnSends } from './own-sends';
import {
  MAX_TX_BYTES,
  SEND_TIMEOUT_MS,
  answerOf,
  createNoteTransaction,
  createSendTransaction,
} from './send-transaction';
import { RELEASE_MS, SECOND_LOOK_MS, createSpentCoins } from './spent-coins';

const COIN = `${'11'.repeat(32)}:5`;

/** A coin of somebody else, which no list of this wallet has. */
const FOREIGN = `${'22'.repeat(32)}:5`;

/** A signed legacy transaction that spends output 5 of each txid and pays `sats` to an empty script. */
function rawTxPaying(sats: number, txids = ['11'.repeat(32)]): string {
  const value = new Uint8Array(8);
  new DataView(value.buffer).setUint32(0, sats, true);
  const inputs = txids.map(txid => `${txid}050000000151ffffffff`).join('');
  return `020000000${txids.length}${inputs}01${hex.encode(value)}00${'00'.repeat(4)}`;
}
/** How a server says that it took `rawTx`: with its txid. */
function taken(rawTx: string): Response {
  return new Response(spendOf(rawTx).txid);
}

const TX_A = rawTxPaying(1);
const TX_B = rawTxPaying(2);

/** A transaction a node could read whose one output script is as long as the limit alone. */
const OVERSIZED_TX = TX_A.replace(
  /00(0{8})$/u,
  `fe${hex.encode(new Uint8Array(new Uint32Array([MAX_TX_BYTES]).buffer))}${'6a'.repeat(MAX_TX_BYTES)}$1`
);

function order(rawTx: string, changes: Partial<SendOrder> = {}): SendOrder {
  return {
    rawTx,
    accountId: 'aabbccdd:0',
    isAccountNamedByRequest: false,
    unlockId: null,
    walletId: null,
    networkId: NetworkIds.mainnet,
    isNetworkNamedBySite: false,
    replacedTxid: null,
    ...changes,
  };
}

/** One browser session: its storage outlives the workers started on it. */
function browserSession() {
  const items = new Map<string, unknown>();
  const storage = { isFull: false };
  const readSpend = vi.fn((_sentOn: SentOn, _question: CoinQuestion) =>
    Promise.reject<CoinSpend>(new Error('the network is not asked here'))
  );
  const condition = vi.fn((_order: SendOrder) => Promise.resolve());
  const post = vi.fn((_url: string, rawTx: string, _signal: AbortSignal) =>
    Promise.resolve(taken(rawTx))
  );
  const keepSent = vi.fn((_attempt: SpendAttempt, _rawTx: string) => Promise.resolve());
  function startWorker() {
    const area = {
      get: (key: string) => Promise.resolve(items.has(key) ? { [key]: items.get(key) } : {}),
      set: (entries: Record<string, unknown>) => {
        if (storage.isFull) return Promise.reject(new Error('QUOTA_BYTES'));
        for (const [key, value] of Object.entries(entries)) items.set(key, structuredClone(value));
        return Promise.resolve();
      },
    };
    const inTurn = createOneAtATime();
    const coins = createSpentCoins({
      area,
      inTurn,
      now: () => Date.now(),
      readSpend,
      ...spendersNotAsked,
    });
    const ownSends = createOwnSends({
      area,
      inTurn,
      now: () => Date.now(),
      coins,
      readWhereabouts: () => Promise.reject(new Error('the network is not asked here')),
      readTransaction: () => Promise.reject(new Error('the network is not asked here')),
      readUnlockId: () => Promise.resolve(null),
    });
    const deps = {
      coins,
      networkOf: (id: string) =>
        Promise.resolve(Object.values(defaultNetworksKeyedById).find(network => network.id === id)),
      conditions: [condition],
    };
    const send = createSendTransaction({ ...deps, ownSends, post, keepSent });
    async function heldNow() {
      return Object.fromEntries((await coins.touchedAmong([COIN])).held);
    }
    return { coins, ownSends, send, note: createNoteTransaction(deps), heldNow };
  }
  return { condition, items, keepSent, post, readSpend, startWorker, storage };
}

/** A transaction of the wallet's own. */
const OWN = { mayShareUnclear: false };

function nodeSays(message: string): Response {
  return new Response(`sendrawtransaction RPC error: {"code":-26,"message":"${message}"}`, {
    status: 400,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('one place sends every transaction', () => {
  it('posts it to the server the wallet knows the network by, and answers its own txid', async () => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    const txid = await send(order(TX_A, { networkId: NetworkIds.testnet4 }));
    expect(txid).toBe(spendOf(TX_A).txid);
    const { bitcoinUrl } = defaultNetworksKeyedById[NetworkIds.testnet4].chain.bitcoin;
    expect(post.mock.calls).toEqual([[bitcoinUrl, TX_A, expect.any(AbortSignal)]]);
    expect(await heldNow()).toEqual({ [COIN]: 'sent' });
  });

  it('notes the coins before the request leaves', async () => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    const seen: unknown[] = [];
    post.mockImplementationOnce(async () => {
      seen.push(await heldNow());
      return taken(TX_A);
    });
    await send(order(TX_A));
    expect(seen).toEqual([{ [COIN]: 'unclear' }]);
  });
});

describe('a stored state that cannot be read', () => {
  it('names no network, so nothing is noted and nothing leaves', async () => {
    const { post, startWorker } = browserSession();
    const { coins, heldNow, ownSends } = startWorker();
    const deps = {
      coins,
      networkOf: () => Promise.reject(new Error('IO error')),
      conditions: [],
    };
    const refused = { reason: 'storage-failed' };
    const send = createSendTransaction({
      ...deps,
      ownSends,
      post,
      keepSent: () => Promise.resolve(),
    });
    await expect(send(order(TX_A))).rejects.toMatchObject(refused);
    const note = createNoteTransaction(deps);
    await expect(note(order(TX_A), [COIN], OWN)).rejects.toMatchObject(refused);
    expect(post).not.toHaveBeenCalled();
    expect(await heldNow()).toEqual({});
  });

  it.each([1, 2])('ends the order in check %i of the wallet, before any request', async check => {
    const { condition, post, readSpend, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    const asked = vi.spyOn(globalThis, 'fetch');
    for (let passed = 1; passed < check; passed++) condition.mockResolvedValueOnce();
    condition.mockRejectedValueOnce(new SendRefusedError('storage-failed'));
    await expect(send(order(TX_A))).rejects.toThrow(
      'The wallet could not read its own state, so nothing was sent.'
    );
    expect(condition).toHaveBeenCalledTimes(check);
    for (const request of [post, readSpend, asked]) expect(request).not.toHaveBeenCalled();
    asked.mockRestore();
    expect(await heldNow()).toEqual({});
  });
});

describe('the bytes of a transaction that left are kept', () => {
  it.each([
    ['once the server took it', () => new Response('ab'.repeat(32))],
    ['when the node has it already', () => nodeSays('txn-already-in-mempool')],
    ['when nobody can tell', () => new Response('', { status: 502 })],
  ])('%s', async (_label, answer) => {
    const { keepSent, post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    const heldThen: unknown[] = [];
    post.mockImplementationOnce(() => Promise.resolve(answer()));
    keepSent.mockImplementationOnce(async () => {
      heldThen.push(await heldNow());
    });
    await answerOf(send(order(TX_A)));
    expect(keepSent.mock.calls).toEqual([
      [
        expect.objectContaining({
          txid: spendOf(TX_A).txid,
          network: NetworkIds.mainnet,
          accountId: 'aabbccdd:0',
        }),
        TX_A,
      ],
    ]);
    // The outcome is noted by then.
    expect(heldThen).toEqual([await heldNow()]);
  });

  it('not when the node turned it down, nor when nothing was sent', async () => {
    const { condition, keepSent, post, startWorker } = browserSession();
    const { send } = startWorker();
    post.mockResolvedValueOnce(nodeSays('min relay fee not met'));
    expect(await answerOf(send(order(TX_A)))).toMatchObject({ result: 'turned-down' });
    condition.mockRejectedValueOnce(new SendRefusedError('locked'));
    expect(await answerOf(send(order(TX_A)))).toMatchObject({ result: 'refused' });
    expect(post).toHaveBeenCalledTimes(1);
    expect(keepSent).not.toHaveBeenCalled();
  });
});

describe('a transaction somebody else may finish and send', () => {
  const both = rawTxPaying(1, ['22'.repeat(32), '11'.repeat(32)]);
  const own = rawTxPaying(3, ['33'.repeat(32)]);

  it('is noted over a coin another one may have used only when its caller says so', async () => {
    const { note } = browserSession().startWorker();
    await note(order(TX_A), [COIN], OWN);
    await expect(note(order(TX_B), [COIN], OWN)).rejects.toMatchObject({
      reason: 'coin-maybe-spent',
    });
    await note(order(TX_A), [COIN], OWN);
    await note(order(TX_B), [COIN], { mayShareUnclear: true });
  });

  it('holds the coins this wallet signed for, and no other', async () => {
    const { startWorker, post } = browserSession();
    const { coins, note, send } = startWorker();
    await note(order(both), [COIN], OWN);
    const { held } = await coins.touchedAmong([COIN, FOREIGN]);
    expect([...held]).toEqual([[COIN, 'unclear']]);
    // A payment with another coin goes out, one with the held coin does not.
    await send(order(own));
    await expect(send(order(TX_B))).rejects.toMatchObject({ reason: 'coin-maybe-spent' });
    expect(post.mock.calls.map(([, rawTx]) => rawTx)).toEqual([own]);
  });

  it('holds them until the network says that nothing spends them, whatever id it knows', async () => {
    const { startWorker, readSpend } = browserSession();
    const { coins, note } = startWorker();
    await note(order(both), [COIN], OWN);
    // Another party's signature gave it another id, and the network has it under that one.
    readSpend.mockImplementation((_network, question) =>
      readCoinSpend('https://api.example', question)
    );
    let spend = { spent: true, status: { confirmed: false } };
    vi.stubGlobal('fetch', (url: string) => {
      const [, ...noted] = new URL(url).searchParams.get('txids')?.split(',') ?? [];
      const outputs = Array.from({ length: 6 }, () => spend);
      return Promise.resolve(Response.json([outputs, ...noted.map(() => [])]));
    });
    for (const _look of [1, 2, 3]) {
      vi.advanceTimersByTime(RELEASE_MS + UNCONFIRMED_ASK_MS);
      expect([...(await coins.touchedAmong([COIN])).held]).toEqual([[COIN, 'sent']]);
    }
    spend = { spent: false, status: { confirmed: false } };
    vi.advanceTimersByTime(UNCONFIRMED_ASK_MS);
    await coins.touchedAmong([COIN]);
    vi.advanceTimersByTime(SECOND_LOOK_MS);
    expect([...(await coins.touchedAmong([COIN])).freed]).toEqual([COIN]);
    vi.unstubAllGlobals();
  });

  it.each([
    ['no coin', []],
    ['a coin it does not spend', [COIN, `${'33'.repeat(32)}:5`]],
  ])('is not noted with %s', async (_label, signed) => {
    const { startWorker, items } = browserSession();
    await expect(startWorker().note(order(both), signed, OWN)).rejects.toMatchObject({
      reason: 'transaction-unreadable',
    });
    expect(items.size).toBe(0);
  });
});

describe('between the note of the coins and the sending', () => {
  it('no server is asked; the look-up of noted coins comes before the note', async () => {
    const steps: string[] = [];
    vi.stubGlobal('fetch', (url: unknown) => {
      steps.push(`fetch ${String(url)}`);
      return Promise.reject(new TypeError('Failed to fetch'));
    });
    const area = { get: () => Promise.resolve({}), set: () => Promise.resolve() };
    const inTurn = createOneAtATime();
    const coins = createSpentCoins({
      area,
      inTurn,
      now: () => Date.now(),
      readSpend() {
        steps.push('read a coin');
        return Promise.reject(new TypeError('Failed to fetch'));
      },
      ...spendersNotAsked,
    });
    const ownSends = createOwnSends({
      area,
      inTurn,
      now: () => Date.now(),
      coins,
      readWhereabouts: () => Promise.reject(new Error('the network is not asked here')),
      readTransaction: () => Promise.reject(new Error('the network is not asked here')),
      readUnlockId: () => Promise.resolve(null),
    });
    const send = createSendTransaction({
      ownSends,
      coins: {
        touchedAmong(...args) {
          steps.push('looked up');
          return coins.touchedAmong(...args);
        },
        async hold(...args) {
          const taken = await coins.hold(...args);
          steps.push('noted');
          return taken;
        },
        hasNoteLeft: attemptId => coins.hasNoteLeft(attemptId),
        mayBeOut: txid => coins.mayBeOut(txid),
        settle(...args) {
          steps.push('settled');
          return coins.settle(...args);
        },
      },
      networkOf(id) {
        steps.push('network configuration');
        const networks = Object.values(defaultNetworksKeyedById);
        return Promise.resolve(networks.find(network => network.id === id));
      },
      conditions: [
        () => {
          steps.push('condition');
          return Promise.resolve();
        },
      ],
      post(_url, rawTx) {
        steps.push('sent');
        return Promise.resolve(taken(rawTx));
      },
      keepSent() {
        steps.push('kept');
        return Promise.resolve();
      },
    });
    await send(order(TX_A));
    expect(steps).toEqual([
      'network configuration',
      'condition',
      'looked up',
      'condition',
      'noted',
      'sent',
      'settled',
      'kept',
    ]);
    vi.unstubAllGlobals();
  });
});

describe('nothing is noted and nothing is sent', () => {
  it.each([
    [
      'a network the wallet does not know',
      order(TX_A, { networkId: 'elsewhere' }),
      'network-unknown',
    ],
    ['bytes that are no transaction', order('0200zz'), 'transaction-unreadable'],
    ['no bytes', order(''), 'transaction-unreadable'],
    ['bytes behind the transaction', order(`${TX_A}00`), 'transaction-unreadable'],
    ['more bytes than a node relays', order(OVERSIZED_TX), 'transaction-unreadable'],
  ])('%s', async (_label, asked, reason) => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    await expect(send(asked)).rejects.toMatchObject({ name: 'SendRefusedError', reason });
    expect(post).not.toHaveBeenCalled();
    expect(await heldNow()).toEqual({});
  });

  it('a condition does not hold', async () => {
    const { condition, post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    condition.mockRejectedValueOnce(new SendRefusedError('locked'));
    await expect(send(order(TX_A))).rejects.toMatchObject({ reason: 'locked' });
    expect(condition).toHaveBeenCalledWith(order(TX_A));
    expect(post).not.toHaveBeenCalled();
    expect(await heldNow()).toEqual({});
  });

  it('a condition of the caller does not hold', async () => {
    const { items, post, startWorker } = browserSession();
    const step = {
      assertMaySend: () => Promise.reject(new SendRefusedError('locked')),
      alsoStore: { 'a-request': 'sending' },
    };
    await expect(startWorker().send(order(TX_A), step)).rejects.toMatchObject({ reason: 'locked' });
    expect(post).not.toHaveBeenCalled();
    expect(items.size).toBe(0);
  });

  it('the storage does not take the note', async () => {
    const { post, startWorker, storage } = browserSession();
    storage.isFull = true;
    await expect(startWorker().send(order(TX_A))).rejects.toMatchObject({
      reason: 'spent-coins-unreadable',
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('another transaction holds the coin', async () => {
    const { post, startWorker } = browserSession();
    const { send } = startWorker();
    await send(order(TX_A));
    await expect(send(order(TX_B))).rejects.toMatchObject({ reason: 'coin-already-spent' });
    expect(post).toHaveBeenCalledTimes(1);
  });
});

it('a transaction that replaces another on purpose takes over its coin', async () => {
  const { post, startWorker } = browserSession();
  const { send, heldNow } = startWorker();
  await send(order(TX_A));
  await send(order(TX_B, { replacedTxid: spendOf(TX_A).txid }));
  expect(post).toHaveBeenCalledTimes(2);
  expect(await heldNow()).toEqual({ [COIN]: 'sent' });
  await expect(send(order(TX_A))).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
  expect(post).toHaveBeenCalledTimes(2);
  // The first one stays known as part of the line, so another one may name it.
  await send(order(rawTxPaying(3), { replacedTxid: spendOf(TX_A).txid }));
  expect(post).toHaveBeenCalledTimes(3);
});

it('a transaction is replaced also when the node has the new one already', async () => {
  const { post, startWorker } = browserSession();
  const { send } = startWorker();
  await send(order(TX_A));
  post.mockResolvedValueOnce(nodeSays('txn-already-in-mempool'));
  const { txid } = spendOf(TX_B);
  expect(await send(order(TX_B, { replacedTxid: spendOf(TX_A).txid }))).toBe(txid);
  await expect(send(order(TX_A))).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
  expect(post).toHaveBeenCalledTimes(2);
});

it.each(['', 'x', 'B1'.repeat(32)])(
  'a name that is no txid is refused before anything is noted: "%s"',
  async replacedTxid => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    await expect(send(order(TX_A, { replacedTxid }))).rejects.toMatchObject({
      reason: 'transaction-unreadable',
    });
    expect(post).not.toHaveBeenCalled();
    expect(await heldNow()).toEqual({});
    await send(order(TX_B));
    expect(post).toHaveBeenCalledTimes(1);
  }
);

it('a transaction in a block is not replaced any more, and the refusal says so', async () => {
  const { post, readSpend, startWorker } = browserSession();
  const { send } = startWorker();
  await send(order(TX_A));
  vi.setSystemTime(Date.now() + RELEASE_MS);
  readSpend.mockResolvedValue('confirmed');
  const bump = order(TX_B, { replacedTxid: spendOf(TX_A).txid });
  await expect(send(bump)).rejects.toThrow(
    'The earlier transaction is already in a block and can no longer be replaced, so nothing was sent.'
  );
  expect(post).toHaveBeenCalledTimes(1);
});

describe('a coin of somebody else', () => {
  it('is asked about like an own one, and free again once the network says so twice', async () => {
    const { post, readSpend, startWorker } = browserSession();
    const { send } = startWorker();
    const first = rawTxPaying(1, ['11'.repeat(32), '22'.repeat(32)]);
    const second = rawTxPaying(1, ['33'.repeat(32), '22'.repeat(32)]);
    readSpend.mockResolvedValue('unspent');
    post.mockResolvedValueOnce(new Response('oops', { status: 502 }));
    await answerOf(send(order(first)));

    await expect(send(order(second))).rejects.toMatchObject({ reason: 'coin-maybe-spent' });
    expect(readSpend).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + RELEASE_MS);
    await expect(send(order(second))).rejects.toMatchObject({ reason: 'coin-free-soon' });
    vi.setSystemTime(Date.now() + SECOND_LOOK_MS);
    expect(await send(order(second))).toBe(spendOf(second).txid);
    const question = { outpoint: FOREIGN, spentBy: [spendOf(first).txid] };
    const { sentOn } = onBuiltIn(NetworkIds.mainnet);
    expect(readSpend.mock.calls).toEqual([
      [sentOn, question],
      [sentOn, question],
    ]);
  });

  it('stays out while the network gives no answer, however often it is asked', async () => {
    const { post, readSpend, startWorker } = browserSession();
    const { send } = startWorker();
    post.mockResolvedValueOnce(new Response('oops', { status: 502 }));
    await answerOf(send(order(rawTxPaying(1, ['22'.repeat(32)]))));
    readSpend.mockRejectedValue(new Error('signal timed out'));
    const other = order(rawTxPaying(2, ['22'.repeat(32)]));
    for (const wait of [RELEASE_MS, SECOND_LOOK_MS]) {
      vi.setSystemTime(Date.now() + wait);
      await expect(send(other)).rejects.toMatchObject({ reason: 'coin-maybe-spent' });
    }
    expect(readSpend).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('that the network knows as spent stays out', async () => {
    const { post, readSpend, startWorker } = browserSession();
    const { send } = startWorker();
    post.mockResolvedValueOnce(new Response('oops', { status: 502 }));
    await answerOf(send(order(rawTxPaying(1, ['22'.repeat(32)]))));
    vi.setSystemTime(Date.now() + RELEASE_MS);
    readSpend.mockResolvedValue('unconfirmed');
    const other = order(rawTxPaying(2, ['22'.repeat(32)]));
    await expect(send(other)).rejects.toMatchObject({ reason: 'coin-already-spent' });
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('a coin that was noted long ago', () => {
  async function twoLooksLater() {
    const session = browserSession();
    const { send } = session.startWorker();
    session.post.mockResolvedValueOnce(new Response('oops', { status: 502 }));
    await answerOf(send(order(TX_A)));
    session.readSpend.mockResolvedValue('unspent');
    vi.setSystemTime(Date.now() + RELEASE_MS);
    await expect(send(order(TX_B))).rejects.toMatchObject({ reason: 'coin-free-soon' });
    vi.setSystemTime(Date.now() + SECOND_LOOK_MS);
    session.post.mockClear();
    session.readSpend.mockClear();
    return { ...session, send };
  }

  it.each([
    ['both hear at once that it is free', false, 'coin-maybe-spent'],
    ['one hears it only when the other is sent', true, 'coin-already-spent'],
  ])('pays for one of two transactions: %s', async (_label, isLate, reason) => {
    const { post, readSpend, send } = await twoLooksLater();
    const looks = [Promise.withResolvers<CoinSpend>(), Promise.withResolvers<CoinSpend>()];
    for (const { promise } of looks) readSpend.mockReturnValueOnce(promise);
    const one = send(order(TX_B));
    const other = answerOf(send(order(rawTxPaying(3))));
    await vi.waitFor(() => expect(readSpend).toHaveBeenCalledTimes(2));
    looks[0].resolve('unspent');
    if (isLate) await one;
    looks[1].resolve('unspent');
    expect(await one).toBe(spendOf(TX_B).txid);
    expect(await other).toEqual({ result: 'refused', reason });
    expect(post.mock.calls.map(([, rawTx]) => rawTx)).toEqual([TX_B]);
  });

  it('is not asked about for an order that is refused anyway', async () => {
    const { condition, post, readSpend, send } = await twoLooksLater();
    condition.mockRejectedValue(new SendRefusedError('locked'));
    await expect(send(order(TX_B))).rejects.toMatchObject({ reason: 'locked' });
    expect(readSpend).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('pays for nothing when the condition stops holding while the network is asked', async () => {
    const { condition, items, post, readSpend, send } = await twoLooksLater();
    readSpend.mockImplementationOnce(() => {
      condition.mockRejectedValue(new SendRefusedError('locked'));
      return Promise.resolve('unspent');
    });
    await expect(send(order(TX_B))).rejects.toMatchObject({ reason: 'locked' });
    expect(post).not.toHaveBeenCalled();
    expect(JSON.stringify([...items.values()])).not.toContain(spendOf(TX_B).txid);
  });
});

describe('the same transaction', () => {
  it('asked for twice at a time is sent once, and both hear what became of it', async () => {
    const { post, startWorker } = browserSession();
    const { send } = startWorker();
    const answer = Promise.withResolvers<Response>();
    post.mockReturnValueOnce(answer.promise);
    const both = Promise.all([answerOf(send(order(TX_A))), answerOf(send(order(TX_A)))]);
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    answer.resolve(nodeSays('min relay fee not met'));
    const [first, second] = await both;
    expect(first).toMatchObject({ result: 'turned-down' });
    expect(second).toEqual(first);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('tells the call that joined, whose own condition and records are not used', async () => {
    const { items, post, startWorker } = browserSession();
    const { send } = startWorker();
    const answer = Promise.withResolvers<Response>();
    post.mockReturnValueOnce(answer.promise);
    const first = {
      assertMaySend: () => Promise.resolve(),
      alsoStore: { first: 1 },
      onJoined: vi.fn(),
    };
    const second = { assertMaySend: vi.fn(), alsoStore: { second: 2 }, onJoined: vi.fn() };
    const both = [send(order(TX_A), first), send(order(TX_A), second)];
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    answer.resolve(taken(TX_A));
    expect(await Promise.all(both)).toEqual([spendOf(TX_A).txid, spendOf(TX_A).txid]);
    expect(first.onJoined).not.toHaveBeenCalled();
    expect(second.onJoined).toHaveBeenCalledTimes(1);
    expect(second.assertMaySend).not.toHaveBeenCalled();
    expect(items.get('first')).toBe(1);
    expect(items.has('second')).toBe(false);
  });

  it('asked for again later is sent again', async () => {
    const { post, startWorker } = browserSession();
    const { send } = startWorker();
    await send(order(TX_A));
    post.mockResolvedValueOnce(nodeSays('txn-already-in-mempool'));
    expect(await send(order(TX_A))).toBe(spendOf(TX_A).txid);
    expect(post).toHaveBeenCalledTimes(2);
  });
});

describe('what became of it', () => {
  it('the node turned it down: its words, and the coin is free', async () => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    post.mockResolvedValueOnce(nodeSays('min relay fee not met'));
    const answer = await answerOf(send(order(TX_A)));
    expect(answer).toEqual({
      result: 'turned-down',
      message: expect.stringMatching(/^broadcast HTTP 400: .*min relay fee not met/u),
    });
    expect(await heldNow()).toEqual({});
  });

  it('the server was busy: when to try again, and the coin is free', async () => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    const busy = { status: 503, headers: { 'Retry-After': '3' } };
    post.mockResolvedValueOnce(new Response('busy, retry shortly', busy));
    expect(await answerOf(send(order(TX_A)))).toEqual({ result: 'busy', retryAfterSeconds: 3 });
    expect(await heldNow()).toEqual({});
  });

  it('another server says that it was busy: nobody can tell, and the coin stays out', async () => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    post.mockResolvedValueOnce(new Response('busy, retry shortly', { status: 503 }));
    const sending = send(order(TX_A, { networkId: NetworkIds.testnet4 }));
    expect(await answerOf(sending)).toMatchObject({ result: 'unknown' });
    expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
  });

  it('another transaction spends the coin: the node turned it down, and the coin stays out', async () => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    post.mockResolvedValueOnce(nodeSays('txn-mempool-conflict'));
    await answerOf(send(order(TX_A)));
    expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
  });

  it.each([
    ['the server names another transaction', () => Promise.resolve(taken(TX_B))],
    ['the server had a fault', () => Promise.resolve(new Response('oops', { status: 502 }))],
    ['another text of a busy server', () => Promise.resolve(new Response('busy', { status: 503 }))],
    ['it refuses us', () => Promise.resolve(new Response('forbidden', { status: 403 }))],
    ['it is asked too often', () => Promise.resolve(new Response('slow down', { status: 429 }))],
    ['the server timed out', () => Promise.resolve(new Response('timeout', { status: 408 }))],
    [
      'the text of the refusal is unheard of',
      () => Promise.resolve(new Response('Interruption by external signal', { status: 400 })),
    ],
    [
      'the refusal is one of the network, not of the node',
      () => Promise.resolve(new Response('ETIMEDOUT', { status: 400 })),
    ],
    ['the connection broke', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'the connection broke in the middle of the answer',
      () =>
        Promise.resolve(
          new Response(new ReadableStream({ start: c => c.error(new TypeError('network error')) }))
        ),
    ],
  ])('nobody can tell, and the coin stays out: %s', async (_label, answer) => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    post.mockImplementationOnce(answer);
    const sending = send(order(TX_A));
    await expect(sending).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect(await answerOf(sending)).toMatchObject({ result: 'unknown' });
    expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
  });

  it('a server that never answers is given up before Chrome ends the worker', async () => {
    vi.useRealTimers();
    // Also with the look-up before it: Chrome's limit is 30 seconds.
    expect(OUTSPEND_TIMEOUT_MS + SEND_TIMEOUT_MS).toBeLessThanOrEqual(25_000);
    const given = new AbortController();
    const timedOut = new Error('signal timed out');
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(given.signal);
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    post.mockImplementationOnce(
      (_url, _rawTx, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(timedOut));
        })
    );
    const sending = answerOf(send(order(TX_A)));
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(timeout).toHaveBeenCalledWith(SEND_TIMEOUT_MS);
    given.abort();
    expect(await sending).toMatchObject({ result: 'unknown' });
    expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
    timeout.mockRestore();
  });

  it('takes 25 seconds at most when no server answers, however many of its coins were noted', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const given = new AbortController();
      setTimeout(() => given.abort(new DOMException('signal timed out', 'TimeoutError')), ms);
      return given.signal;
    });
    function neverAnswers(signal: AbortSignal) {
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('signal timed out')));
      });
    }
    const asked = vi.fn((_url: string, { signal }: { signal: AbortSignal }) =>
      neverAnswers(signal)
    );
    vi.stubGlobal('fetch', asked);
    const { post, readSpend, startWorker } = browserSession();
    readSpend.mockImplementation((_network, question) =>
      readCoinSpend('https://bitcoin.example', question)
    );
    post.mockImplementation((_url, _rawTx, signal) => neverAnswers(signal));
    const { send } = startWorker();
    const threeCoins = order(
      rawTxPaying(
        1,
        ['11', '22', '33'].map(byte => byte.repeat(32))
      )
    );
    async function timed() {
      const from = Date.now();
      const { result } = await answerOf(send(threeCoins));
      return { result, seconds: (Date.now() - from) / 1000 };
    }
    const first = timed();
    await vi.advanceTimersByTimeAsync(RELEASE_MS + SEND_TIMEOUT_MS);
    expect(await first).toEqual({ result: 'unknown', seconds: 20 });
    expect(asked).not.toHaveBeenCalled();

    // All three are asked about at the same time, each once, and then the one request leaves.
    const again = timed();
    await vi.advanceTimersByTimeAsync(RELEASE_MS);
    expect(await again).toEqual({ result: 'unknown', seconds: 25 });
    expect(asked).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
    timeout.mockRestore();
  });

  it('a worker that ends while it sends leaves the note to the next one', async () => {
    const { post, startWorker } = browserSession();
    post.mockReturnValueOnce(new Promise(() => undefined));
    void startWorker().send(order(TX_A));
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    const next = startWorker();
    expect(await next.heldNow()).toEqual({ [COIN]: 'unclear' });
    await expect(next.send(order(TX_B))).rejects.toMatchObject({ reason: 'coin-maybe-spent' });
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('the last look, once the coins are noted', () => {
  function refuses() {
    return Promise.reject(new SendRefusedError('limits-changed'));
  }

  it('comes after the note and after another send, right before the request', async () => {
    const { post, startWorker } = browserSession();
    const { send, heldNow, coins } = startWorker();
    const other = Promise.withResolvers<void>();
    const steps: string[] = [];
    const first = send(order(rawTxPaying(1, ['22'.repeat(32)])), {
      assertMaySend: () => other.promise,
    });
    post.mockImplementation((_url, rawTx) => {
      steps.push(rawTx === TX_A ? 'request' : 'the other request');
      return Promise.resolve(taken(rawTx));
    });
    const second = send(order(TX_A), {
      lastLook: () => {
        steps.push('look');
        // What the caller does next runs before anything that waits for its turn.
        void coins.touchedAmong([]).then(() => steps.push('whoever is next'));
        return Promise.resolve();
      },
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(steps).toEqual([]);
    other.resolve();
    await Promise.all([first, second]);
    expect(steps.indexOf('request')).toBe(steps.indexOf('look') + 1);
    expect(await heldNow()).toEqual({ [COIN]: 'sent' });
  });

  it('refuses: nothing leaves, and the coin pays for the next one', async () => {
    const { post, startWorker } = browserSession();
    const { send, heldNow } = startWorker();
    await expect(send(order(TX_A), { lastLook: refuses })).rejects.toMatchObject({
      reason: 'limits-changed',
    });
    expect(post).not.toHaveBeenCalled();
    expect(await heldNow()).toEqual({});
    await send(order(TX_B));
    expect(post.mock.calls.map(([, rawTx]) => rawTx)).toEqual([TX_B]);
  });

  /** An agent's send whose last look waits, and a person's of the same transaction. */
  async function joinedByAPerson() {
    const all = browserSession();
    const worker = all.startWorker();
    const answer = Promise.withResolvers<void>();
    const isAsked = Promise.withResolvers<void>();
    const agent = worker.send(order(TX_A), {
      lastLook() {
        isAsked.resolve();
        return answer.promise;
      },
    });
    await isAsked.promise;
    const onJoined = vi.fn();
    const person = worker.send(order(TX_A), { onJoined });
    await vi.waitFor(() => expect(onJoined).toHaveBeenCalledTimes(1));
    return { ...all, ...worker, agent, person, answer, onJoined };
  }
  const refusal = new SendRefusedError('limits-changed');

  it('refuses the agent: a person who joined sends it once, with a note of their own', async () => {
    const { agent, person, answer, post, items, heldNow, onJoined } = await joinedByAPerson();
    const notes: unknown[] = [];
    post.mockImplementation(async () => {
      notes.push(structuredClone(items.get('cat21:spent-coins')));
      expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
      return taken(TX_A);
    });
    answer.reject(refusal);
    const [ofAgent, ofPerson] = await Promise.allSettled([agent, person]);
    expect(ofAgent).toEqual({ status: 'rejected', reason: refusal });
    expect(ofPerson).toEqual({ status: 'fulfilled', value: spendOf(TX_A).txid });
    expect(post).toHaveBeenCalledTimes(1);
    expect(onJoined).toHaveBeenCalledTimes(1);
    expect(notes).toEqual([{ [COIN]: expect.objectContaining({ notes: [expect.anything()] }) }]);
    expect(await heldNow()).toEqual({ [COIN]: 'sent' });
  });

  it('refuses the agent: of two persons who joined, one sends it and the other hears that', async () => {
    const { agent, person, answer, post, send } = await joinedByAPerson();
    const other = send(order(TX_A));
    answer.reject(refusal);
    const ends = await Promise.allSettled([agent, person, other]);
    expect(ends.map(({ status }) => status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('refuses the agent and its note stays: the person who joined sends nothing over it', async () => {
    const { agent, person, answer, post, storage, heldNow } = await joinedByAPerson();
    storage.isFull = true;
    answer.reject(refusal);
    const [ofAgent, ofPerson] = await Promise.allSettled([agent, person]);
    expect(ofAgent).toEqual({ status: 'rejected', reason: refusal });
    expect(ofPerson).toMatchObject({
      status: 'rejected',
      reason: { reason: 'spent-coins-unreadable' },
    });
    expect(post).not.toHaveBeenCalled();
    expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
  });

  it('refuses the agent and its note stays: storage that works again at once changes nothing', async () => {
    const { agent, person, answer, post, storage } = await joinedByAPerson();
    storage.isFull = true;
    answer.reject(refusal);
    const recovered = agent.catch(() => void (storage.isFull = false));
    const [ofPerson] = await Promise.allSettled([person, recovered]);
    expect(ofPerson).toMatchObject({
      status: 'rejected',
      reason: { reason: 'spent-coins-unreadable' },
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses the agent: who comes later joins the person who is sending it', async () => {
    const { agent, person, answer, post, send } = await joinedByAPerson();
    const request = Promise.withResolvers<Response>();
    post.mockImplementation(() => request.promise);
    answer.reject(refusal);
    await expect(agent).rejects.toBe(refusal);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const hasJoined = Promise.withResolvers<void>();
    const later = send(order(TX_A), { onJoined: hasJoined.resolve });
    await hasJoined.promise;
    request.resolve(taken(TX_A));
    const { txid } = spendOf(TX_A);
    expect(await Promise.all([person, later])).toEqual([txid, txid]);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('allows it and the outcome is unknown: the person who joined hears just that', async () => {
    const { agent, person, answer, post } = await joinedByAPerson();
    post.mockResolvedValue(new Response('oops', { status: 502 }));
    answer.resolve();
    const ends = await Promise.allSettled([agent, person]);
    for (const end of ends) {
      expect(end).toMatchObject({
        status: 'rejected',
        reason: expect.any(BroadcastOutcomeUnknownError),
      });
    }
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('refuses: the note another transaction has for the same coin stays', async () => {
    const { items, startWorker } = browserSession();
    const { note, heldNow } = startWorker();
    await note(order(TX_A), [COIN], OWN);
    const noted = structuredClone(items.get('cat21:spent-coins'));
    await expect(
      note(order(TX_B), [COIN], { mayShareUnclear: true, lastLook: refuses })
    ).rejects.toMatchObject({
      reason: 'limits-changed',
    });
    expect(items.get('cat21:spent-coins')).toEqual(noted);
    expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
  });

  it('refuses while the storage does not let the note go: the coin stays held, nothing was sent', async () => {
    const { post, startWorker, storage } = browserSession();
    const { send, heldNow } = startWorker();
    const refused = send(order(TX_A), {
      lastLook() {
        storage.isFull = true;
        return refuses();
      },
    });
    await expect(refused).rejects.toMatchObject({
      reason: 'limits-changed',
      message: expect.stringContaining('so nothing was sent.'),
    });
    storage.isFull = false;
    expect(post).not.toHaveBeenCalled();
    expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
  });
});

describe('a transaction whose earlier try may have been sent', () => {
  /** A session in which the bitcoin API answered the first try of TX_A with a 502. */
  async function afterUnknownTry() {
    const session = browserSession();
    session.post.mockResolvedValueOnce(new Response('oops', { status: 502 }));
    const worker = session.startWorker();
    await expect(worker.send(order(TX_A))).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    return { ...session, worker };
  }
  function toldOf(sending: Promise<string>) {
    return sending.catch((err: unknown) => (err instanceof Error ? err.message : err));
  }
  const maybeSent = /^The transaction may have been sent\./u;

  it.each(SEND_REFUSALS)('is not called unsent when it is refused now: %s', async reason => {
    const { condition, post, worker } = await afterUnknownTry();
    condition.mockRejectedValue(new SendRefusedError(reason));
    const told = await toldOf(worker.send(order(TX_A)));
    expect(told).toMatch(maybeSent);
    expect(told).not.toMatch(/nothing was sent|Start again/iu);
    // True also of one that only a site got.
    expect(told).toContain('it was signed before and may already be on its way');
    // Another one over the same coin was never sent.
    await expect(worker.send(order(TX_B))).rejects.toMatchObject({ reason });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('is not called unsent when the last look refuses it now', async () => {
    const { post, worker } = await afterUnknownTry();
    function lastLook() {
      return Promise.reject(new SendRefusedError('limits-changed'));
    }
    expect(await toldOf(worker.send(order(TX_A), { lastLook }))).toMatch(maybeSent);
    expect(await worker.heldNow()).toEqual({ [COIN]: 'unclear' });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('is not called unsent when its network is not stored any more', async () => {
    const { worker } = await afterUnknownTry();
    const elsewhere = { networkId: 'gone' };
    expect(await toldOf(worker.send(order(TX_A, elsewhere)))).toMatch(maybeSent);
    await expect(worker.send(order(TX_B, elsewhere))).rejects.toMatchObject({
      reason: 'network-unknown',
    });
  });

  it('is not called unsent when the server is busy now', async () => {
    const { heldNow, post, send } = await afterUnknownTry().then(({ worker, ...session }) => ({
      ...session,
      ...worker,
    }));
    post.mockResolvedValueOnce(new Response('busy, retry shortly', { status: 503 }));
    expect(await toldOf(send(order(TX_A)))).toMatch(maybeSent);
    expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
  });

  it('is not called unsent when the notes cannot be read, which would tell', async () => {
    const { items, post, startWorker } = browserSession();
    items.set('cat21:spent-coins', 'unreadable');
    expect(await toldOf(startWorker().send(order(TX_A)))).toMatch(maybeSent);
    expect(post).not.toHaveBeenCalled();
  });

  it.each(['busy', 'refused'])('is not called unsent by either of two calls: %s', async end => {
    const { condition, post, worker } = await afterUnknownTry();
    const onJoined = vi.fn();
    const inUse = Promise.withResolvers<void>();
    // The first call waits here until the second has joined it.
    condition.mockReturnValueOnce(inUse.promise);
    post.mockResolvedValueOnce(new Response('busy, retry shortly', { status: 503 }));
    const both = [worker.send(order(TX_A)), worker.send(order(TX_A), { onJoined })].map(toldOf);
    await vi.waitFor(() => expect(onJoined).toHaveBeenCalledTimes(1));
    if (end === 'busy') inUse.resolve();
    else inUse.reject(new SendRefusedError('locked'));
    for (const told of await Promise.all(both)) expect(told).toMatch(maybeSent);
    expect(post).toHaveBeenCalledTimes(end === 'busy' ? 2 : 1);
  });

  it('is called unsent once the node turned that try down', async () => {
    const { condition, post, startWorker } = browserSession();
    const { send } = startWorker();
    await send(order(TX_A));
    // Its refused try stays known beside the one it was to replace.
    const replacement = order(TX_B, { replacedTxid: spendOf(TX_A).txid });
    post.mockResolvedValueOnce(nodeSays('min relay fee not met'));
    await expect(send(replacement)).rejects.toThrow('min relay fee not met');
    condition.mockRejectedValue(new SendRefusedError('locked'));
    await expect(send(replacement)).rejects.toMatchObject({ reason: 'locked' });
  });
});

describe('a later try the node turns down', () => {
  const tooLowFee = 'min relay fee not met';
  const tooLowReplacement = 'insufficient fee, rejecting replacement';

  function noAnswer() {
    return Promise.resolve(new Response('oops', { status: 502 }));
  }
  /**
   * The answer that an earlier try may be out, with the node's words about this one; null when
   * it never came to the node.
   */
  function mayBeSent(words: string | null) {
    return {
      result: 'unknown',
      detail: expect.stringContaining('may already be on its way'),
      turnedDown: words === null ? null : expect.stringContaining(words),
    };
  }
  function isTurnedDown(words: string) {
    return { result: 'turned-down', message: expect.stringContaining(words) };
  }

  it.each([tooLowFee, 'too-long-mempool-chain', tooLowReplacement])(
    'leaves an open one open, and its coin out, for every later one and worker: %s',
    async words => {
      const { post, startWorker } = browserSession();
      post.mockImplementationOnce(noAnswer);
      expect(await answerOf(startWorker().send(order(TX_A)))).toMatchObject({
        result: 'unknown',
        turnedDown: null,
      });
      for (const { heldNow, send } of [startWorker(), startWorker()]) {
        post.mockResolvedValueOnce(nodeSays(words));
        expect(await answerOf(send(order(TX_A)))).toEqual(mayBeSent(words));
        expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
      }
    }
  );

  it('leaves it open also when the network has freed its coin', async () => {
    const { post, readSpend, startWorker } = browserSession();
    const { heldNow, send } = startWorker();
    post.mockImplementationOnce(noAnswer);
    await answerOf(send(order(TX_A)));
    readSpend.mockResolvedValue('unspent');
    for (const ms of [RELEASE_MS, SECOND_LOOK_MS]) {
      vi.advanceTimersByTime(ms);
      await heldNow();
    }
    expect(await heldNow()).toEqual({});
    const next = startWorker();
    post.mockResolvedValueOnce(nodeSays(tooLowFee));
    expect(await answerOf(next.send(order(TX_A)))).toEqual(mayBeSent(tooLowFee));
    // The coin is as free as before.
    expect(await next.heldNow()).toEqual({});
  });

  it.each<[string, () => Promise<Response>]>([
    ['sent', () => Promise.resolve(new Response('ok'))],
    ['open', noAnswer],
  ])(
    'leaves it open also when another transaction has its freed coin now: that one is %s',
    async (_, answer) => {
      const { post, readSpend, startWorker } = browserSession();
      const { heldNow, send } = startWorker();
      post.mockImplementationOnce(noAnswer);
      await answerOf(send(order(TX_A)));
      readSpend.mockResolvedValue('unspent');
      for (const ms of [RELEASE_MS, SECOND_LOOK_MS]) {
        vi.advanceTimersByTime(ms);
        await heldNow();
      }
      post.mockImplementationOnce(answer);
      await answerOf(startWorker().send(order(TX_B)));
      expect(post.mock.lastCall?.[1]).toBe(TX_B);
      expect(await answerOf(startWorker().send(order(TX_A)))).toEqual(mayBeSent(null));
      // The wallet refused it, since the coin is in the other one.
      expect(post).toHaveBeenCalledTimes(2);
    }
  );

  it.each([
    [tooLowFee, {}],
    [tooLowReplacement, { [COIN]: 'unclear' }],
  ])('after one it turned down too is just that: %s', async (words, held) => {
    const { post, startWorker } = browserSession();
    for (const { heldNow, send } of [startWorker(), startWorker()]) {
      post.mockResolvedValueOnce(nodeSays(words));
      expect(await answerOf(send(order(TX_A)))).toEqual(isTurnedDown(words));
      expect(await heldNow()).toEqual(held);
    }
  });

  it('after one it turned down and an open one leaves that one open', async () => {
    const { post, startWorker } = browserSession();
    const { send } = startWorker();
    post.mockResolvedValueOnce(nodeSays(tooLowFee));
    await answerOf(send(order(TX_A)));
    post.mockImplementationOnce(noAnswer);
    await answerOf(send(order(TX_A)));
    post.mockResolvedValueOnce(nodeSays(tooLowFee));
    expect(await answerOf(send(order(TX_A)))).toEqual(mayBeSent(tooLowFee));
  });

  it('is told as open when that could not be stored', async () => {
    const { post, startWorker, storage } = browserSession();
    const { heldNow, send } = startWorker();
    post.mockImplementationOnce(() => {
      storage.isFull = true;
      return Promise.resolve(nodeSays(tooLowFee));
    });
    expect(await answerOf(send(order(TX_A)))).toEqual(mayBeSent(tooLowFee));
    expect(await heldNow()).toEqual({ [COIN]: 'unclear' });
  });

  it('leaves what only a site got open', async () => {
    const { post, startWorker } = browserSession();
    const { note, send } = startWorker();
    await note(order(TX_A), [COIN], OWN);
    post.mockResolvedValueOnce(nodeSays(tooLowFee));
    expect(await answerOf(send(order(TX_A)))).toEqual(mayBeSent(tooLowFee));
  });
});

it('tells whether a transaction may have gone out while another send has its turn', async () => {
  const { coins, send } = browserSession().startWorker();
  const isLooking = Promise.withResolvers<void>();
  const look = Promise.withResolvers<void>();
  const other = send(order(TX_A), {
    lastLook() {
      isLooking.resolve();
      return look.promise;
    },
  });
  await isLooking.promise;
  const told: boolean[] = [];
  for (const rawTx of [TX_A, TX_B]) {
    void coins.mayBeOut(spendOf(rawTx).txid).then(answer => told.push(answer));
  }
  await vi.advanceTimersByTimeAsync(0);
  // The one about to leave is noted by now.
  expect(told).toEqual([true, false]);
  look.resolve();
  await other;
});

it('tells each end of an order as data', async () => {
  expect(await answerOf(Promise.resolve('cd'.repeat(32)))).toEqual({
    result: 'sent',
    txid: 'cd'.repeat(32),
  });
  expect(await answerOf(Promise.reject(new SendRefusedError('locked')))).toEqual({
    result: 'refused',
    reason: 'locked',
  });
  expect(await answerOf(Promise.reject(new BroadcastNotSentError(null)))).toEqual({
    result: 'busy',
    retryAfterSeconds: null,
  });
});
