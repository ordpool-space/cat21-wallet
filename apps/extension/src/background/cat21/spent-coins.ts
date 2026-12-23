/**
 * The coins this wallet's transactions spend, kept from before a transaction is
 * sent, so no other one is built or sent with a coin the servers still list. In
 * `chrome.storage.session`, since Chrome stops an idle service worker; that
 * area is closed to content scripts (its default access level, pinned by the
 * architecture spec) and empties with the browser. The service worker is its
 * only writer.
 *
 * A coin carries one note per try to send it, with the transaction's id, its
 * account and its network, written before the request leaves (`unclear`) and rewritten when the
 * answer is in. A sure refusal takes its own note away and no other.
 *
 * Otherwise only the network frees a coin. `RELEASE_MS` after its last note the
 * fixed server of its own network is asked, whatever network the wallet is on
 * by then. The coin is free once that server has said twice, at least
 * `SECOND_LOOK_MS` apart, that nothing spends it and that it knows none of the
 * noted transactions: a server that has just started shows an empty mempool for
 * a moment. Any other answer in between starts this anew, and a failed one says
 * nothing. A coin that is spent stays out: for good in a block, else until the
 * next look `UNCONFIRMED_ASK_MS` later.
 *
 * A coin freed this way stays known as `freed`, so it is chosen after all others.
 *
 * Storage that cannot be read, holds another shape or does not take a note
 * refuses (`SpentCoinsError`); it is never read as empty.
 */
import type { BroadcastOutcome } from '@shared/cat21/after-broadcast';
import { type SpentCoinRefusal, UNCONFIRMED_ASK_MS } from '@shared/cat21/spent-coin-refusals';
import {
  type HeldAs,
  type SpendAttempt,
  type SpendOutcome,
  isFixedNetworkId,
  isOutpoint,
  isTxid,
  worstOf,
} from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';

import type { createOneAtATime } from './one-at-a-time';
import type { CoinQuestion, CoinSpend } from './outspend-read';

const SPENT_COINS_KEY = 'cat21:spent-coins';

/** How long a coin's last note stands before the network's answer may free it. */
export const RELEASE_MS = 10 * 60_000;

/** How far apart the two answers that free a coin are at least. */
export const SECOND_LOOK_MS = 60_000;

interface SpendNote {
  /** The try's id. */
  id: string;
  txid: string;
  accountId: string;
  /** Milliseconds since the epoch, when the note was written. */
  at: number;
  outcome: SpendOutcome;
  /** The transaction it replaces on purpose, or null. */
  replacedTxid: string | null;
}

/** The network's last answer about a coin, and since when it says so. */
interface NetworkAnswer {
  spend: CoinSpend;
  since: number;
  at: number;
}

interface SpentCoin {
  network: SpendAttempt['network'];
  notes: SpendNote[];
  answer: NetworkAnswer | null;
  /** Whether the network freed it once. A coin with neither note nor answer is free. */
  wasFreed: boolean;
}

type SpentCoinMap = Map<string, SpentCoin>;

class SpentCoinsError extends Error {
  constructor(options?: { cause: unknown }) {
    super('spent-coins-unreadable' satisfies SpentCoinRefusal, options);
    this.name = 'SpentCoinsError';
  }
}

interface SessionAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

interface SpentCoinsDeps {
  area: SessionAreaLike;
  /** The one queue of every step that reads and writes these records, or others with them. */
  inTurn: ReturnType<typeof createOneAtATime>;
  now(): number;
  /** Asks the fixed server of `network` what became of the coin; rejects when it cannot tell. */
  readSpend(network: SpendAttempt['network'], question: CoinQuestion): Promise<CoinSpend>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSpendNote(value: unknown): value is SpendNote {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    isTxid(value.txid) &&
    typeof value.accountId === 'string' &&
    Number.isSafeInteger(value.at) &&
    (value.outcome === 'sent' || value.outcome === 'unclear') &&
    (value.replacedTxid === null || isTxid(value.replacedTxid))
  );
}

function isAnswer(value: unknown): value is NetworkAnswer | null {
  return (
    value === null ||
    (isRecord(value) &&
      (value.spend === 'unspent' || value.spend === 'unconfirmed' || value.spend === 'confirmed') &&
      Number.isSafeInteger(value.since) &&
      Number.isSafeInteger(value.at))
  );
}

function isSpentCoin(value: unknown): value is SpentCoin {
  return (
    isRecord(value) &&
    isFixedNetworkId(value.network) &&
    Array.isArray(value.notes) &&
    value.notes.every(isSpendNote) &&
    isAnswer(value.answer) &&
    typeof value.wasFreed === 'boolean' &&
    (value.notes.length > 0 || value.answer !== null || value.wasFreed)
  );
}

/** Whether nothing was noted on the coin since `earlier` was read. */
function hasSameNotes(earlier: SpentCoin, coin: SpentCoin | undefined): boolean {
  return (
    coin !== undefined &&
    earlier.notes.length === coin.notes.length &&
    earlier.notes.every(({ id, at, outcome }, i) => {
      const note = coin.notes[i];
      return note.id === id && note.at === at && note.outcome === outcome;
    })
  );
}

function isSpentOnNetwork({ answer }: SpentCoin): boolean {
  return answer !== null && answer.spend !== 'unspent';
}

/** What became of the transaction that holds the coin; null when none does. */
function outcomeOf(coin: SpentCoin): SpendOutcome | null {
  if (isSpentOnNetwork(coin)) return 'sent';
  if (coin.notes.length === 0 && !coin.answer) return null;
  // One clear broadcast is enough: the coin is spent, whatever became of another.
  return coin.notes.some(({ outcome }) => outcome === 'sent') ? 'sent' : 'unclear';
}

/** A noted transaction: the coins it spends, and what became of it. */
interface NotedTransaction {
  outpoints: Set<string>;
  outcome: SpendOutcome;
}

/**
 * The transaction `txid` and every noted one that replaces it, or that it replaces, over
 * any steps. Empty without a note of `txid`: a name nobody noted stands for nothing.
 */
function lineOf(coins: SpentCoinMap, txid: string): Map<string, NotedTransaction> {
  const noted = new Map<string, NotedTransaction>();
  const pairs: [string, string][] = [];
  for (const [outpoint, { notes }] of coins) {
    for (const note of notes) {
      const { outpoints, outcome } = noted.get(note.txid) ?? {
        outpoints: new Set<string>(),
        outcome: 'unclear',
      };
      noted.set(note.txid, {
        outpoints: outpoints.add(outpoint),
        outcome: note.outcome === 'sent' ? 'sent' : outcome,
      });
      if (note.replacedTxid !== null) pairs.push([note.txid, note.replacedTxid]);
    }
  }
  const line = new Map<string, NotedTransaction>();
  const open = [txid];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const transaction = noted.get(next);
    if (!transaction || line.has(next)) continue;
    line.set(next, transaction);
    for (const [one, other] of pairs) {
      if (one === next) open.push(other);
      if (other === next) open.push(one);
    }
  }
  return line;
}

/** How the coin is held by transactions outside `line`. */
function heldBeyond(coin: SpentCoin, line: ReadonlyMap<string, NotedTransaction>): HeldAs | null {
  const notes = coin.notes.filter(({ txid }) => !line.has(txid));
  // The last one it had was of the line: the transaction that is replaced holds it.
  if (notes.length === 0 && coin.notes.length > 0) return null;
  return heldAs({ ...coin, notes });
}

/** How the coin is held; null when it is not. */
function heldAs(coin: SpentCoin): HeldAs | null {
  const outcome = outcomeOf(coin);
  return outcome === 'unclear' && coin.answer?.spend === 'unspent' ? 'soon-free' : outcome;
}

function withNote(
  coins: SpentCoinMap,
  { id, txid, accountId, network, outpoints }: SpendAttempt,
  { outcome, at, replacedTxid }: Pick<SpendNote, 'outcome' | 'at' | 'replacedTxid'>
): void {
  for (const outpoint of outpoints) {
    const coin = coins.get(outpoint);
    const notes = (coin?.notes ?? []).filter(note => note.id !== id);
    const answer = coin && isSpentOnNetwork(coin) ? coin.answer : null;
    coins.set(outpoint, {
      network,
      notes: [...notes, { id, txid, accountId, at, outcome, replacedTxid }],
      answer,
      wasFreed: coin?.wasFreed ?? false,
    });
  }
}

/** Keeps only the notes `isKept` holds for; a coin without any that is not spent is free. */
function keepNotes(
  coins: SpentCoinMap,
  outpoints: readonly string[],
  isKept: (note: SpendNote) => boolean
): void {
  for (const outpoint of outpoints) {
    const coin = coins.get(outpoint);
    if (!coin) continue;
    const notes = coin.notes.filter(isKept);
    if (notes.length > 0 || isSpentOnNetwork(coin)) coins.set(outpoint, { ...coin, notes });
    else if (coin.wasFreed) coins.set(outpoint, { ...coin, notes, answer: null });
    else coins.delete(outpoint);
  }
}

interface HoldOptions {
  /** The transaction this one replaces on purpose. */
  replacedTxid?: string | null;
  assertMayHold?(): Promise<void>;
  /** Session records by their keys. */
  alsoStore?: Record<string, unknown>;
}

/** The coins of a list this wallet's transactions touched. */
export interface TouchedCoins {
  /** Not to be spent, and how each is held. */
  held: ReadonlyMap<string, HeldAs>;
  /** Held once and free again: chosen after all others. */
  freed: ReadonlySet<string>;
}

export function createSpentCoins({ area, inTurn, now, readSpend }: SpentCoinsDeps) {
  async function load(): Promise<SpentCoinMap> {
    let stored: unknown;
    try {
      stored = (await area.get(SPENT_COINS_KEY))[SPENT_COINS_KEY];
    } catch (cause) {
      throw new SpentCoinsError({ cause });
    }
    if (stored === undefined) return new Map();
    if (!isRecord(stored)) throw new SpentCoinsError();
    const coins: SpentCoinMap = new Map();
    for (const [outpoint, coin] of Object.entries(stored)) {
      if (!isOutpoint(outpoint) || !isSpentCoin(coin)) throw new SpentCoinsError();
      coins.set(outpoint, coin);
    }
    return coins;
  }

  async function write(coins: SpentCoinMap, others?: Record<string, unknown>): Promise<void> {
    try {
      await area.set({ ...others, [SPENT_COINS_KEY]: Object.fromEntries(coins) });
    } catch (cause) {
      throw new SpentCoinsError({ cause });
    }
  }

  /** Whether the network is to be asked: the last note and the last answer are old enough. */
  function isDue({ notes, answer }: SpentCoin): boolean {
    if (!notes.every(({ at }) => now() - at >= RELEASE_MS)) return false;
    if (!answer) return notes.length > 0;
    switch (answer.spend) {
      case 'unspent':
        return now() - answer.since >= SECOND_LOOK_MS;
      case 'unconfirmed':
        return now() - answer.at >= UNCONFIRMED_ASK_MS;
      case 'confirmed':
        return false;
      default: {
        const exhaustive: never = answer.spend;
        return exhaustive;
      }
    }
  }

  /** The coin as the network's answer leaves it. */
  function answered(coin: SpentCoin, spend: CoinSpend): SpentCoin {
    const at = now();
    const isSecond = spend === 'unspent' && coin.answer?.spend === 'unspent';
    const since = isSecond && coin.answer ? coin.answer.since : at;
    return isSecond && at - since >= SECOND_LOOK_MS
      ? { ...coin, notes: [], answer: null, wasFreed: true }
      : { ...coin, answer: { spend, since, at } };
  }

  /** Asks the network about a coin that is due, and keeps the answer. */
  async function askNetwork(outpoint: string, asked: SpentCoin): Promise<void> {
    let spend: CoinSpend;
    try {
      spend = await readSpend(asked.network, {
        outpoint,
        spentBy: asked.notes.map(({ txid }) => txid),
      });
    } catch (err) {
      // It stays out, which is the safe side, and is asked for again.
      logger.error('The network did not say what became of a coin, so it stays out', err);
      return;
    }
    await inTurn(async () => {
      const coins = await load();
      const coin = coins.get(outpoint);
      // An "unspent" from before the last note says nothing about that one.
      if (!coin || (spend === 'unspent' && !hasSameNotes(asked, coin))) return;
      coins.set(outpoint, answered(coin, spend));
      await write(coins);
    });
  }

  return {
    /**
     * Notes the coins of a transaction before it is sent, in one step with the
     * check that no other transaction holds one of them. Answers how that other one
     * holds it, or null once every note is stored; with an answer nothing
     * is noted. The same transaction may always be sent again. One that replaces
     * another on purpose (`replacedTxid`) may spend the coins of that one and of its other
     * replacements, when it shares a coin with each of them, and of no other. A note
     * the storage does not take rejects: nothing may be sent.
     *
     * `assertMayHold` is asked in the same step, right before the write; when it
     * rejects, so does this, and nothing is written. `alsoStore` goes out in the
     * one call that writes the notes, so both are stored or neither is.
     */
    hold(
      attempt: SpendAttempt,
      { replacedTxid = null, assertMayHold, alsoStore }: HoldOptions = {}
    ): Promise<HeldAs | null> {
      return inTurn(async () => {
        const coins = await load();
        const line =
          replacedTxid === null ? new Map<string, NotedTransaction>() : lineOf(coins, replacedTxid);
        // Only one transaction of a line can go through, and only because each spends a coin
        // of every other. One this one shares no coin with could go through beside it.
        for (const [txid, { outpoints, outcome }] of line) {
          if (txid === attempt.txid) continue;
          if (!attempt.outpoints.some(outpoint => outpoints.has(outpoint))) return outcome;
        }
        const taken = attempt.outpoints.flatMap(outpoint => {
          const coin = coins.get(outpoint);
          if (!coin || coin.notes.some(({ txid }) => txid === attempt.txid)) return [];
          return heldBeyond(coin, line) ?? [];
        });
        if (taken.length > 0) return worstOf(taken);
        await assertMayHold?.();
        withNote(coins, attempt, { outcome: 'unclear', at: now(), replacedTxid });
        await write(coins, alsoStore);
        return null;
      });
    },

    /**
     * Keeps what became of a try. It never rejects, since the transaction may be out: a
     * change the storage does not take leaves the note from before the request.
     */
    async settle(
      attempt: SpendAttempt,
      outcome: BroadcastOutcome,
      { replacedTxid = null }: Pick<HoldOptions, 'replacedTxid'> = {}
    ): Promise<void> {
      try {
        await inTurn(async () => {
          const coins = await load();
          if (outcome === 'refused') keepNotes(coins, attempt.outpoints, n => n.id !== attempt.id);
          else withNote(coins, attempt, { outcome, at: now(), replacedTxid });
          // The coins of a replaced transaction are held by the one that replaced it.
          if (outcome === 'sent' && replacedTxid !== null)
            keepNotes(coins, attempt.outpoints, ({ txid }) => txid === attempt.txid);
          await write(coins);
        });
      } catch (err) {
        logger.error('What became of a broadcast was not stored; its coins stay out', err);
      }
    },

    /** Which of `outpoints` are held or freed. Rejects when that cannot be known. */
    async touchedAmong(outpoints: readonly string[]): Promise<TouchedCoins> {
      const coins = await inTurn(load);
      await Promise.all(
        [...new Set(outpoints)].map(async outpoint => {
          const coin = coins.get(outpoint);
          if (coin && isDue(coin)) await askNetwork(outpoint, coin);
        })
      );
      const left = await inTurn(load);
      const held = new Map<string, HeldAs>();
      const freed = new Set<string>();
      for (const outpoint of outpoints) {
        const coin = left.get(outpoint);
        if (!coin) continue;
        const how = heldAs(coin);
        if (how) held.set(outpoint, how);
        else freed.add(outpoint);
      }
      return { held, freed };
    },
  };
}
