/**
 * The coins this wallet's broadcasts spent, the agent's and the popup's, kept
 * so the agent never pays with one while electrs still lists it. In
 * `chrome.storage.session`, since Chrome stops an idle service worker; that
 * area is closed to content scripts (its default access level, pinned by the
 * architecture spec) and empties with the browser. The service worker is its
 * only writer.
 *
 * A coin is released in two ways only:
 *   - a read of the account it belongs to, started after the broadcast, no
 *     longer lists it as unspent. A read of another account says nothing about it;
 *   - after an unclear outcome also once `UNCLEAR_RELEASE_MS` have passed and an
 *     outspend read, made then, says it is unspent. A failed one releases nothing.
 *
 * Storage that cannot be read, holds another shape, or does not take a
 * broadcast's coins refuses (`SpentCoinsError`); it is never read as empty.
 */
import { type SpendOutcome, isOutpoint } from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';

const SPENT_COINS_KEY = 'cat21:spent-coins';

/** How long a coin of an unclear broadcast waits before an outspend read may release it. */
export const UNCLEAR_RELEASE_MS = 10 * 60_000;

interface SpentCoin {
  /** Milliseconds since the epoch, when the broadcast's outcome was known. */
  at: number;
  outcome: SpendOutcome;
  /** The account read that listed the coin, null until one did. */
  readBy: string | null;
}

type SpentCoinMap = Map<string, SpentCoin>;

export class SpentCoinsError extends Error {
  constructor(options?: { cause: unknown }) {
    super('spent-coins-unreadable', options);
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
  /** Asks the network whether the outpoint is unspent; rejects when it cannot tell. */
  isUnspent(outpoint: string): Promise<boolean>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSpentCoin(value: unknown): value is SpentCoin {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.at) &&
    (value.outcome === 'sent' || value.outcome === 'unclear') &&
    (value.readBy === null || typeof value.readBy === 'string')
  );
}

/**
 * Both notes of one coin as one: a coin that clearly went out stays so,
 * whatever a later broadcast of it answered.
 */
function merged(earlier: SpentCoin | undefined, later: SpentCoin): SpentCoin {
  return {
    at: later.at,
    outcome: earlier?.outcome === 'sent' ? 'sent' : later.outcome,
    readBy: later.readBy ?? earlier?.readBy ?? null,
  };
}

export function createSpentCoins({ area, now, isUnspent }: SpentCoinsDeps) {
  let queue: Promise<unknown> = Promise.resolve();
  /** Coins the storage has not taken yet; every step tries again to store them. */
  const unsaved: SpentCoinMap = new Map();
  /** Per account read, the coins its last one named, for a broadcast that follows. */
  const lastKnown = new Map<string, ReadonlySet<string>>();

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
      coins.set(outpoint, { at: coin.at, outcome: coin.outcome, readBy: coin.readBy });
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

  /** The stored coins with the unsaved ones, which are stored first. */
  async function load(): Promise<SpentCoinMap> {
    const coins = await readStored();
    const saving = [...unsaved];
    if (saving.length === 0) return coins;
    for (const [outpoint, coin] of saving) coins.set(outpoint, merged(coins.get(outpoint), coin));
    await write(coins);
    for (const [outpoint, coin] of saving) {
      if (unsaved.get(outpoint) === coin) unsaved.delete(outpoint);
    }
    return coins;
  }

  /** Takes `outpoint` out unless a broadcast spent it again since `seen` was read. */
  function release(outpoint: string, seen: SpentCoin): Promise<void> {
    return oneAtATime(async () => {
      const coins = await load();
      if (coins.get(outpoint)?.at !== seen.at) return;
      coins.delete(outpoint);
      await write(coins);
    });
  }

  /** A failed read is logged and says no: the coin stays, which is the safe side. */
  async function saysUnspent(outpoint: string): Promise<boolean> {
    try {
      return await isUnspent(outpoint);
    } catch (err) {
      logger.error('The outspend read failed, so the coin stays out for the agent', err);
      return false;
    }
  }

  return {
    /**
     * Notes the coins of a broadcast. It never rejects, since the broadcast
     * stands; coins the storage does not take block the agent until it does.
     */
    async remember(outpoints: readonly string[], outcome: SpendOutcome): Promise<void> {
      const at = now();
      for (const outpoint of outpoints) {
        const reader = [...lastKnown].find(([, known]) => known.has(outpoint));
        const coin = { at, outcome, readBy: reader ? reader[0] : null };
        unsaved.set(outpoint, merged(unsaved.get(outpoint), coin));
      }
      try {
        await oneAtATime(load);
      } catch (err) {
        logger.error('Spent coins were not stored; the agent signs nothing until they are', err);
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
          const isLater = before.get(outpoint)?.at === coin.at;
          if (readBy === account && isLater && !unspent.has(outpoint)) coins.delete(outpoint);
          else if (readBy !== coin.readBy) coins.set(outpoint, { ...coin, readBy });
          else continue;
          changed = true;
        }
        if (changed) await write(coins);
      });
      return value;
    },

    /** Which of `outpoints` the agent may not spend; rejects when that cannot be known. */
    async spentAmong(outpoints: readonly string[]): Promise<ReadonlySet<string>> {
      const coins = await oneAtATime(load);
      for (const outpoint of new Set(outpoints)) {
        const coin = coins.get(outpoint);
        if (coin?.outcome !== 'unclear' || now() - coin.at < UNCLEAR_RELEASE_MS) continue;
        if (await saysUnspent(outpoint)) await release(outpoint, coin);
      }
      const left = await oneAtATime(load);
      return new Set(outpoints.filter(outpoint => left.has(outpoint)));
    },
  };
}
