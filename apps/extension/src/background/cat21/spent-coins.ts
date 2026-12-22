/**
 * The coins this wallet's broadcasts spent, the agent's and the popup's, kept
 * so the agent never pays with one while electrs still lists it. In
 * `chrome.storage.session`, since Chrome stops an idle service worker; that
 * area is closed to content scripts (its default access level, pinned by the
 * architecture spec) and empties with the browser. The service worker is its
 * only writer.
 *
 * A coin carries one note per attempt to broadcast it, written before the
 * request leaves (`unclear`) and rewritten when the answer is in. A clear
 * refusal takes its own note away and no other.
 *
 * A coin is released in two ways only:
 *   - a read of the account it belongs to, started after its last note, no
 *     longer lists it as unspent. A read of another account says nothing about it;
 *   - `OUTSPEND_RELEASE_MS` after its last note, when an outspend read made
 *     then says it is unspent: the transaction was never taken, or dropped. This
 *     also frees a coin no account read lists, as a cat's. A failed read or one
 *     that cannot tell releases nothing. One that says it is spent counts the coin
 *     as sent. A confirmed spend is final and not asked for again; an unconfirmed
 *     one may still be dropped or replaced, so it is asked for again every
 *     `UNCONFIRMED_ASK_MS`.
 *
 * A release forgets nothing for a call that already runs: it chose its coins
 * before, and its transaction would replace the one that spent them. So the
 * worker also counts every spend it hears of (`mark`), and a call asks what was
 * spent since its own start, released or not. That list lives in memory only:
 * a call never outlives its worker, and a call of the next one reads anew.
 *
 * Storage that cannot be read, holds another shape, or does not take a note
 * refuses (`SpentCoinsError`); it is never read as empty.
 */
import type { SpentCoinRefusal } from '@shared/cat21/spent-coin-refusals';
import { type SpendAttempt, type SpendOutcome, isOutpoint } from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';

import type { CoinSpend } from './outspend-read';

const SPENT_COINS_KEY = 'cat21:spent-coins';

/** How long a coin's last note stands before an outspend read may release it. */
export const OUTSPEND_RELEASE_MS = 10 * 60_000;

/**
 * How long an "unconfirmed" outspend answer stands. An hour is about six blocks:
 * most transactions are confirmed by then and never asked for again. Each ask is
 * a request an agent's call waits for, and a coin whose transaction was dropped,
 * which is rare, is only free an hour later than it could be.
 */
export const UNCONFIRMED_ASK_MS = 60 * 60_000;

interface SpendNote {
  /** The attempt's id. */
  id: string;
  /** Milliseconds since the epoch, when the note was written. */
  at: number;
  outcome: SpendOutcome;
}

/** A spend this worker heard of; the numbers count up in the order they came in. */
interface HeardSpend {
  number: number;
  /** Milliseconds since the epoch. */
  at: number;
  outcome: SpendOutcome;
}

interface SpentCoin {
  /** Empty only on a coin the network said is spent; any other without a note is not kept. */
  notes: SpendNote[];
  /** The account read that listed the coin, null until one did. */
  readBy: string | null;
  /** The network's last word that a transaction spends it, whatever became of ours, and when. */
  spend: { isConfirmed: boolean; at: number } | null;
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

/** What one read of an account's coins found, by outpoint. */
export interface CoinListing {
  /** Listed as unspent. */
  unspent: ReadonlySet<string>;
  /** Named as the account's, a pending transaction's inputs included. */
  known: ReadonlySet<string>;
}

interface SpentCoinsDeps {
  area: SessionAreaLike;
  now(): number;
  /** Asks the network what became of the outpoint; rejects when it cannot tell. */
  readSpend(outpoint: string): Promise<CoinSpend>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSpendNote(value: unknown): value is SpendNote {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    Number.isSafeInteger(value.at) &&
    (value.outcome === 'sent' || value.outcome === 'unclear')
  );
}

function isSpend(value: unknown): value is SpentCoin['spend'] {
  return (
    value === null ||
    (isRecord(value) && typeof value.isConfirmed === 'boolean' && Number.isSafeInteger(value.at))
  );
}

function isSpentCoin(value: unknown): value is SpentCoin {
  return (
    isRecord(value) &&
    Array.isArray(value.notes) &&
    isSpend(value.spend) &&
    (value.notes.length > 0 || value.spend !== null) &&
    value.notes.every(isSpendNote) &&
    (value.readBy === null || typeof value.readBy === 'string')
  );
}

/** Whether nothing was noted on the coin since `earlier` was read. */
function hasSameNotes(earlier: SpentCoin | undefined, coin: SpentCoin | undefined): boolean {
  return (
    earlier !== undefined &&
    coin !== undefined &&
    earlier.notes.length === coin.notes.length &&
    earlier.notes.every(({ id, at, outcome }, i) => {
      const note = coin.notes[i];
      return note.id === id && note.at === at && note.outcome === outcome;
    })
  );
}

/** One clear broadcast is enough: the coin is spent, whatever became of another. */
function outcomeOf(outcomes: readonly SpendOutcome[]): SpendOutcome {
  return outcomes.includes('sent') ? 'sent' : 'unclear';
}

function outcomeOfCoin({ notes, spend }: SpentCoin): SpendOutcome {
  return spend ? 'sent' : outcomeOf(notes.map(({ outcome }) => outcome));
}

/** A note to write, or with `refused` to take away, on every coin of one attempt. */
interface NoteChange {
  attempt: SpendAttempt;
  outcome: SpendOutcome | 'refused';
  at: number;
  /** Per outpoint, the account read that listed it. */
  readBy: ReadonlyMap<string, string>;
}

function applyTo(coins: SpentCoinMap, { attempt, outcome, at, readBy }: NoteChange): void {
  for (const outpoint of attempt.outpoints) {
    const coin = coins.get(outpoint);
    const notes = (coin?.notes ?? []).filter(({ id }) => id !== attempt.id);
    if (outcome !== 'refused') notes.push({ id: attempt.id, at, outcome });
    const spend = coin?.spend ?? null;
    if (notes.length === 0 && !spend) coins.delete(outpoint);
    else {
      const reader = readBy.get(outpoint) ?? coin?.readBy ?? null;
      coins.set(outpoint, { notes, readBy: reader, spend });
    }
  }
}

export function createSpentCoins({ area, now, readSpend }: SpentCoinsDeps) {
  let queue: Promise<unknown> = Promise.resolve();
  /** Changes the storage has not taken yet, in order; every step tries again to store them. */
  const unsaved = new Set<NoteChange>();
  /** Per account read, the coins its last one named, for a broadcast that follows. */
  const lastKnown = new Map<string, ReadonlySet<string>>();
  /** Every spend this worker heard of, by outpoint and attempt, with its number. */
  const heardOf = new Map<string, Map<string, HeardSpend>>();
  let heard = 0;

  /** Runs `step` after every earlier one; its result and failure go to its caller. */
  function oneAtATime<T>(step: () => Promise<T>): Promise<T> {
    const result = queue.then(step);
    // The queue only orders the steps; each caller gets its own outcome.
    queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  async function readStored(): Promise<SpentCoinMap> {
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
      coins.set(outpoint, {
        notes: coin.notes.map(({ id, at, outcome }) => ({ id, at, outcome })),
        readBy: coin.readBy,
        spend: coin.spend && { isConfirmed: coin.spend.isConfirmed, at: coin.spend.at },
      });
    }
    return coins;
  }

  async function write(coins: SpentCoinMap): Promise<void> {
    try {
      await area.set({ [SPENT_COINS_KEY]: Object.fromEntries(coins) });
    } catch (cause) {
      throw new SpentCoinsError({ cause });
    }
  }

  /** The stored coins with the unsaved changes, which are stored first. */
  async function load(): Promise<SpentCoinMap> {
    const coins = await readStored();
    const saving = [...unsaved];
    if (saving.length === 0) return coins;
    for (const change of saving) applyTo(coins, change);
    await write(coins);
    for (const change of saving) unsaved.delete(change);
    return coins;
  }

  function hear({ id, outpoints }: SpendAttempt, outcome: NoteChange['outcome']): void {
    heard += 1;
    for (const outpoint of outpoints) {
      const attempts = heardOf.get(outpoint) ?? new Map<string, HeardSpend>();
      if (outcome === 'refused') attempts.delete(id);
      else attempts.set(id, { number: heard, at: now(), outcome });
      heardOf.set(outpoint, attempts);
    }
  }

  /** What became of the spends of `outpoint` heard of after `mark`, or null when there was none. */
  function heardSince(outpoint: string, mark: number): SpendOutcome | null {
    const later = [...(heardOf.get(outpoint)?.values() ?? [])].filter(s => s.number > mark);
    return later.length > 0 ? outcomeOf(later.map(({ outcome }) => outcome)) : null;
  }

  /** Takes `outpoint` out unless something was noted on it since `seen` was read. */
  function release(outpoint: string, seen: SpentCoin): Promise<void> {
    return oneAtATime(async () => {
      const coins = await load();
      if (!hasSameNotes(seen, coins.get(outpoint))) return;
      coins.delete(outpoint);
      await write(coins);
    });
  }

  function markSpent(outpoint: string, isConfirmed: boolean): Promise<void> {
    return oneAtATime(async () => {
      const coins = await load();
      const coin = coins.get(outpoint);
      if (!coin) return;
      coins.set(outpoint, { ...coin, spend: { isConfirmed, at: now() } });
      await write(coins);
    });
  }

  /** Whether the coin is one to ask the network about: its last note and answer are old. */
  function isDue({ notes, spend }: SpentCoin): boolean {
    if (spend && (spend.isConfirmed || now() - spend.at < UNCONFIRMED_ASK_MS)) return false;
    return notes.every(({ at }) => now() - at >= OUTSPEND_RELEASE_MS);
  }

  /** Asks the network about a coin that is due, and keeps the answer. */
  async function askNetwork(outpoint: string, coin: SpentCoin): Promise<void> {
    let spend: CoinSpend;
    try {
      spend = await readSpend(outpoint);
    } catch (err) {
      // It stays out, which is the safe side, and is asked for again.
      logger.error('The outspend read failed, so the coin stays out for the agent', err);
      return;
    }
    await (spend === 'unspent'
      ? release(outpoint, coin)
      : markSpent(outpoint, spend === 'confirmed'));
  }

  function changeOf(attempt: SpendAttempt, outcome: NoteChange['outcome']): NoteChange {
    const readBy = new Map<string, string>();
    for (const [account, known] of lastKnown) {
      for (const outpoint of attempt.outpoints)
        if (known.has(outpoint)) readBy.set(outpoint, account);
    }
    return { attempt, outcome, at: now(), readBy };
  }

  return {
    /** The count of spends heard of so far; a call takes it before it reads a coin. */
    mark: () => heard,

    /** The mark of a page that read its coins from `since` on, by the clock both share. */
    markAt(since: number): number {
      const earlier = [...heardOf.values()].flatMap(attempts =>
        [...attempts.values()].filter(({ at }) => at < since).map(({ number }) => number)
      );
      return Math.max(0, ...earlier);
    },

    /**
     * Notes the coins of the agent's transaction before it is sent, in one step
     * with the check that no other broadcast has noted one of them, nor spent
     * one since `mark`, the start of the call. Answers the outcome of that other one, or null once the note is stored. A
     * note the storage does not take rejects and is not tried again: nothing is sent.
     */
    holdForAgent(attempt: SpendAttempt, mark: number): Promise<SpendOutcome | null> {
      return oneAtATime(async () => {
        const coins = await load();
        const taken = attempt.outpoints.flatMap(outpoint => {
          const since = heardSince(outpoint, mark);
          const coin = coins.get(outpoint);
          return [...(coin ? [outcomeOfCoin(coin)] : []), ...(since ? [since] : [])];
        });
        if (taken.length > 0) return outcomeOf(taken);
        applyTo(coins, changeOf(attempt, 'unclear'));
        await write(coins);
        hear(attempt, 'unclear');
        return null;
      });
    },

    /**
     * Notes the coins of a broadcast, whatever else is noted on them. It never
     * rejects, since the broadcast stands; a change the storage does not take
     * blocks the agent until it does. Answers whether it is stored.
     */
    async note(attempt: SpendAttempt, outcome: NoteChange['outcome']): Promise<boolean> {
      hear(attempt, outcome);
      unsaved.add(changeOf(attempt, outcome));
      try {
        await oneAtATime(load);
        return true;
      } catch (err) {
        logger.error('Spent coins were not stored; the agent signs nothing until they are', err);
        return false;
      }
    },

    /** Runs one read of the coins of `account` and releases what it no longer lists. */
    async duringRead<T>(
      account: string,
      read: () => Promise<T>,
      listingOf: (value: T) => CoinListing
    ): Promise<T> {
      // Only a coin noted before the read starts can be released by it.
      const before = await oneAtATime(load);
      const value = await read();
      const { unspent, known } = listingOf(value);
      lastKnown.set(account, known);
      await oneAtATime(async () => {
        const coins = await load();
        let changed = false;
        for (const [outpoint, coin] of [...coins]) {
          const readBy = known.has(outpoint) ? account : coin.readBy;
          const isLater = hasSameNotes(before.get(outpoint), coin);
          if (readBy === account && isLater && !unspent.has(outpoint)) coins.delete(outpoint);
          else if (readBy !== coin.readBy) coins.set(outpoint, { ...coin, readBy });
          else continue;
          changed = true;
        }
        if (changed) await write(coins);
      });
      return value;
    },

    /**
     * Which of `outpoints` the agent may not spend, each with what became of
     * its broadcast: those noted, and those spent since `mark` though a read
     * released them since. Rejects when that cannot be known.
     */
    async spentAmong(
      outpoints: readonly string[],
      mark: number
    ): Promise<ReadonlyMap<string, SpendOutcome>> {
      const coins = await oneAtATime(load);
      for (const outpoint of new Set(outpoints)) {
        const coin = coins.get(outpoint);
        if (coin && isDue(coin)) await askNetwork(outpoint, coin);
      }
      const left = await oneAtATime(load);
      return new Map(
        outpoints.flatMap(outpoint => {
          const coin = left.get(outpoint);
          const outcome = coin ? outcomeOfCoin(coin) : heardSince(outpoint, mark);
          return outcome ? [[outpoint, outcome] as const] : [];
        })
      );
    },
  };
}
