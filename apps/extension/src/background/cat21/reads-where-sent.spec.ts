import { spendersNotAsked } from '@tests/unit/spenders-not-asked';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import { spendOf } from '@shared/cat21/spent-outpoints';

import { storedNetworkOf } from './decode-wallet-probe-state';
import { createOneAtATime } from './one-at-a-time';
import { OUTSPEND_TIMEOUT_MS } from './outspend-read';
import { createOwnSends } from './own-sends';
import { readsWhereItWasSent } from './reads-where-sent';
import { createSendTransaction } from './send-transaction';
import { RELEASE_MS, SECOND_LOOK_MS, createSpentCoins } from './spent-coins';

const ACCOUNT = 'aabbccdd:0';
const ON_TESTNET = { accountId: ACCOUNT, network: NetworkIds.testnet };
const ALICE = `0014${'a1'.repeat(20)}`;
/** The same in both byte orders. */
const PARENT = '11'.repeat(32);
const COIN = `${PARENT}:0`;
/** Spends output 0 of `PARENT` and pays 1,000 sats to `ALICE`. */
const RAW = `0200000001${PARENT}0000000000ffffffff01e80300000000000016${ALICE}${'00'.repeat(4)}`;
const { txid: TXID } = spendOf(RAW);
const OTHER = 'ee'.repeat(32);
const MINE = 'https://mine.example/api';
const THEIRS = 'https://theirs.example/api';
const { origin: MY_SERVER } = new URL(MINE);
const { origin: THEIR_SERVER } = new URL(THEIRS);
const { origin: BUILT_IN_SERVER } = new URL(
  defaultNetworksKeyedById.testnet.chain.bitcoin.bitcoinUrl
);

/** A testnet the person added, as the wallet stores it. */
function added(id: string, bitcoinUrl: string) {
  const url = 'https://stacks.example';
  const bitcoinNetwork = 'testnet3';
  return { id, name: id, chainId: 2147483648, url, bitcoinNetwork, mode: 'testnet', bitcoinUrl };
}

/** The outspends of a server that knows the coin and not the transaction. */
function neverSeen(txids: string[]): unknown[] {
  return txids.map(txid => (txid === PARENT ? [{ spent: false }] : []));
}
/** The same once a block holds another transaction with that coin. */
function overtaken(txids: string[]): unknown[] {
  const spend = { spent: true, txid: OTHER, status: { confirmed: true } };
  return txids.map(txid => (txid === PARENT ? [spend] : []));
}
/** The ones of a server that has the transaction too. */
function seen(txids: string[]): unknown[] {
  return txids.map(() => [{ spent: false }]);
}

/**
 * The service worker of a wallet with two added testnets beside the built-in one, whose
 * broadcasts all break off. It notes every question to a server, the broadcasts aside.
 */
function wallet() {
  const networks = new Map(
    [added('mine', MINE), added('theirs', THEIRS)].map(network => [network.id, network])
  );
  const answers = new Map<string, (txids: string[]) => unknown[]>();
  const broken = new Map<string, (signal: AbortSignal) => Promise<Response>>();
  const asked: URL[] = [];
  vi.stubGlobal('fetch', (input: string, { signal }: { signal: AbortSignal }) => {
    const url = new URL(input);
    asked.push(url);
    const failure = broken.get(url.origin);
    if (failure) return failure(signal);
    const txids = url.searchParams.get('txids');
    if (txids === null) return Promise.resolve(new Response('not found', { status: 404 }));
    const answer = answers.get(url.origin) ?? neverSeen;
    return Promise.resolve(new Response(JSON.stringify(answer(txids.split(',')))));
  });
  function networkOf(id: string) {
    const root = { networks: { entities: Object.fromEntries(networks) } };
    return Promise.resolve(storedNetworkOf(root, id));
  }
  const items = new Map<string, unknown>();
  const area = {
    get: (key: string) => Promise.resolve(items.has(key) ? { [key]: items.get(key) } : {}),
    set(entries: Record<string, unknown>) {
      for (const [key, value] of Object.entries(entries)) items.set(key, structuredClone(value));
      return Promise.resolve();
    },
  };
  const shared = { area, inTurn: createOneAtATime(), now: () => Date.now() };
  const { readSpend, readWhereabouts, readTransaction } = readsWhereItWasSent(networkOf);
  const coins = createSpentCoins({ ...shared, readSpend, ...spendersNotAsked });
  const ownSends = createOwnSends({
    ...shared,
    coins,
    readWhereabouts,
    readTransaction,
    readUnlockId: () => Promise.resolve('unlock'),
  });
  const send = createSendTransaction({
    coins,
    ownSends,
    networkOf,
    conditions: [],
    post: () => Promise.reject(new TypeError('Failed to fetch')),
    keepSent: () => Promise.resolve(),
  });
  /** What the coin is held as after the two looks that can free it. */
  async function heldInTheEnd() {
    vi.advanceTimersByTime(RELEASE_MS);
    await coins.touchedAmong([COIN]);
    vi.advanceTimersByTime(SECOND_LOOK_MS);
    return (await coins.touchedAmong([COIN])).held.get(COIN) ?? 'free';
  }
  /** What Home says of the transaction, and how its coin is held, after one look of each. */
  async function look() {
    // A server that does not answer is given up by the time limit of the question.
    const giveUp = new AbortController();
    const limit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(giveUp.signal);
    const looking = ownSends.linesOf(ON_TESTNET);
    await vi.advanceTimersByTimeAsync(0);
    giveUp.abort(new Error('signal timed out'));
    const [line] = await looking;
    const held = (await coins.touchedAmong([COIN])).held.get(COIN) ?? 'free';
    if (limit.mock.calls.length > 0) expect(limit).toHaveBeenCalledWith(OUTSPEND_TIMEOUT_MS);
    limit.mockRestore();
    return { home: line.state, coin: held };
  }
  return {
    answers,
    broken,
    heldInTheEnd,
    look,
    standing: async () => {
      const question = { outpoints: [COIN], txid: OTHER, networkId: NetworkIds.testnet };
      return (await coins.standingOf(question)).standing;
    },
    networks,
    ownSends,
    /** Every server that was asked something, once. */
    servers: () => [...new Set(asked.map(({ origin }) => origin))],
    paths: () => asked.map(({ pathname }) => pathname),
    async sendUnclear(networkId: string) {
      const sending = send({
        rawTx: RAW,
        accountId: ACCOUNT,
        isAccountNamedByRequest: false,
        unlockId: 'unlock',
        walletId: 'this wallet',
        networkId,
        isNetworkNamedBySite: false,
        replacedTxid: null,
      });
      await expect(sending).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('what became of an unclear send is asked where it was sent', () => {
  it.each([
    ['an added network', 'mine', MY_SERVER],
    ['the built-in network', NetworkIds.testnet, BUILT_IN_SERVER],
  ])('on %s: at its server and at no other', async (_label, networkId, server) => {
    const { ownSends, sendUnclear, servers } = wallet();
    await sendUnclear(networkId);
    expect((await ownSends.triesTo(ON_TESTNET, ALICE)).open).toEqual([TXID]);
    expect(await ownSends.holdingUpAgent(ON_TESTNET, ALICE)).toEqual([TXID]);
    expect(await ownSends.linesOf(ON_TESTNET)).toHaveLength(1);
    expect(servers()).toEqual([server]);
  });

  it('and what overtook it is read there as well', async () => {
    const { answers, ownSends, paths, sendUnclear, servers } = wallet();
    answers.set(MY_SERVER, overtaken);
    await sendUnclear('mine');
    await ownSends.triesTo(ON_TESTNET, ALICE);
    expect(paths()).toEqual(['/api/txs/outspends', `/api/tx/${OTHER}`]);
    expect(servers()).toEqual([MY_SERVER]);
  });

  it.each([
    ['is removed', null],
    ['has another server by now', added('mine', THEIRS)],
  ])('its network %s: nobody is asked, and it stays unclear', async (_label, changed) => {
    const { networks, ownSends, sendUnclear, servers } = wallet();
    await sendUnclear('mine');
    if (changed) networks.set('mine', changed);
    else networks.delete('mine');
    expect((await ownSends.triesTo(ON_TESTNET, ALICE)).open).toEqual([TXID]);
    expect(await ownSends.holdingUpAgent(ON_TESTNET, ALICE)).toEqual([TXID]);
    expect(await ownSends.linesOf(ON_TESTNET)).toHaveLength(1);
    expect(servers()).toEqual([]);
    // It is there again as it was.
    networks.set('mine', added('mine', MINE));
    vi.advanceTimersByTime(60_000);
    await ownSends.linesOf(ON_TESTNET);
    expect(servers()).toEqual([MY_SERVER]);
  });
});

describe('a transaction sent on two networks of one chain', () => {
  it('is one payment, asked for at both, and one that knows it is enough', async () => {
    const { answers, ownSends, sendUnclear, servers } = wallet();
    await sendUnclear('mine');
    await sendUnclear('theirs');
    expect(await ownSends.linesOf(ON_TESTNET)).toHaveLength(1);
    expect(servers()).toEqual([MY_SERVER, THEIR_SERVER]);
    answers.set(THEIR_SERVER, seen);
    vi.advanceTimersByTime(60_000);
    expect(await ownSends.linesOf(ON_TESTNET)).toEqual([]);
    expect(await ownSends.holdingUpAgent(ON_TESTNET, ALICE)).toEqual([]);
  });

  it('is still asked for at the other when one of them is removed', async () => {
    const { answers, networks, ownSends, sendUnclear, servers } = wallet();
    await sendUnclear('mine');
    await sendUnclear('theirs');
    networks.delete('mine');
    answers.set(THEIR_SERVER, seen);
    expect(await ownSends.linesOf(ON_TESTNET)).toEqual([]);
    expect(servers()).toEqual([THEIR_SERVER]);
  });
});

describe('what became of its coin is asked where it was sent', () => {
  it.each([
    ['an added network', 'mine', MY_SERVER],
    ['the built-in network', NetworkIds.testnet, BUILT_IN_SERVER],
  ])('on %s: at its server and at no other', async (_label, networkId, server) => {
    const { heldInTheEnd, sendUnclear, servers, standing } = wallet();
    await sendUnclear(networkId);
    expect(await standing()).toBe('signed-before');
    expect(await heldInTheEnd()).toBe('free');
    expect(servers()).toEqual([server]);
  });

  it.each([
    ['is removed', null],
    ['has another server by now', added('mine', THEIRS)],
  ])('its network %s: nobody is asked, and it stays out', async (_label, changed) => {
    const { heldInTheEnd, networks, sendUnclear, servers, standing } = wallet();
    await sendUnclear('mine');
    if (changed) networks.set('mine', changed);
    else networks.delete('mine');
    expect(await heldInTheEnd()).toBe('unclear');
    await expect(standing()).rejects.toThrow('The network it was sent on is not in the wallet');
    expect(servers()).toEqual([]);
    networks.set('mine', added('mine', MINE));
    expect(await heldInTheEnd()).toBe('free');
    expect(servers()).toEqual([MY_SERVER]);
  });

  it('sent on two networks: it is free only when both say so', async () => {
    const { answers, heldInTheEnd, networks, sendUnclear, servers, standing } = wallet();
    await sendUnclear('mine');
    await sendUnclear('theirs');
    networks.delete('mine');
    expect(await heldInTheEnd()).toBe('unclear');
    networks.set('mine', added('mine', MINE));
    expect(await heldInTheEnd()).toBe('free');
    expect(servers()).toEqual([THEIR_SERVER, MY_SERVER]);

    answers.set(THEIR_SERVER, seen);
    expect(await standing()).toBe('spent');
  });

  it('sent on two networks: one that has the transaction is enough to keep it out', async () => {
    const { answers, heldInTheEnd, sendUnclear } = wallet();
    await sendUnclear('mine');
    await sendUnclear('theirs');
    answers.set(THEIR_SERVER, seen);
    expect(await heldInTheEnd()).toBe('sent');
  });
});

describe('its coin is free, and Home says so, only by the word of every server it was sent to', () => {
  type Wallet = ReturnType<typeof wallet>;
  function breaks(how: (signal: AbortSignal) => Promise<Response>) {
    return ({ broken }: Wallet) => broken.set(MY_SERVER, how);
  }
  function untilGivenUp(signal: AbortSignal) {
    return new Promise<Response>((_resolve, reject) => {
      function giveUp() {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      }
      if (signal.aborted) giveUp();
      signal.addEventListener('abort', giveUp);
    });
  }
  const waysToFail: [string, (of: Wallet) => unknown][] = [
    ['answers with an error', breaks(() => Promise.resolve(new Response('oops', { status: 503 })))],
    ['cannot be reached', breaks(() => Promise.reject(new TypeError('Failed to fetch')))],
    ['does not answer', breaks(untilGivenUp)],
    ['is of a network that is not in the wallet any more', of => of.networks.delete('mine')],
  ];

  describe.each([
    ['the only one', ['mine']],
    ['one of two, and the other one does not know the transaction', ['mine', 'theirs']],
  ])('a server that is %s', (_which, sentOn) => {
    it.each(waysToFail)('and %s frees nothing', async (_label, fail) => {
      const of = wallet();
      for (const networkId of sentOn) await of.sendUnclear(networkId);
      fail(of);
      // Ten looks, each far enough from the last one to be the second answer.
      vi.advanceTimersByTime(RELEASE_MS);
      for (let looks = 0; looks < 10; looks += 1) {
        expect(await of.look()).toEqual({ home: 'unclear', coin: 'unclear' });
        vi.advanceTimersByTime(SECOND_LOOK_MS);
      }

      of.broken.clear();
      of.networks.set('mine', added('mine', MINE));
      expect(await of.look()).toEqual({ home: 'unclear', coin: 'soon-free' });
      // Its first answer alone is not enough, however often it is asked in the same minute.
      vi.advanceTimersByTime(SECOND_LOOK_MS - 1);
      expect(await of.look()).toEqual({ home: 'unclear', coin: 'soon-free' });
      vi.advanceTimersByTime(1);
      expect(await of.look()).toEqual({ home: 'freed', coin: 'free' });
    });
  });

  it('and a failed question between its two answers is none of them', async () => {
    const of = wallet();
    await of.sendUnclear('mine');
    vi.advanceTimersByTime(RELEASE_MS);
    expect(await of.look()).toEqual({ home: 'unclear', coin: 'soon-free' });
    vi.advanceTimersByTime(SECOND_LOOK_MS);
    of.broken.set(MY_SERVER, () => Promise.reject(new TypeError('Failed to fetch')));
    expect(await of.look()).toEqual({ home: 'unclear', coin: 'soon-free' });
    of.broken.clear();
    expect(await of.look()).toEqual({ home: 'freed', coin: 'free' });
  });
});
