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
 * answer is in. A sure refusal frees the coins of its own try and of no other.
 *
 * Transactions that replace one another are a line, and only one of a line can go
 * through, because each spends a coin of every other. Every note carries the id of
 * its line, that of its latest try, so the line needs no walk from one to the next. Its members keep their notes: one that was replaced can still
 * go through, and one that was refused holds no coin but stays known. Its coins are
 * freed one by one, like all others, and the line ends with the last of them: until then
 * a freed coin still counts when another one joins. Once a block holds one of its coins
 * it takes no further member.
 *
 * Otherwise only the network frees a coin. `RELEASE_MS` after its last note the
 * server its transaction was sent to is asked (`SentOn`), whatever network the wallet is
 * on by then. The coin is free once that server has said twice, at least
 * `SECOND_LOOK_MS` apart, that nothing spends it and that it knows none of the
 * noted transactions: a server that has just started shows an empty mempool for
 * a moment. Of several servers all have to say so. One that is no longer in the wallet
 * says nothing, so the coin stays out until the browser session ends. Any other answer in between starts this anew, and a failed one says
 * nothing. A coin that is spent stays out: for good in a block, else until the
 * next look `UNCONFIRMED_ASK_MS` later.
 *
 * A coin freed this way stays known as `freed`, with the transactions it was held for
 * (`freedFrom`): only a person uses it, after all others, since one of them can still come later.
 *
 * Storage that cannot be read, holds another shape or does not take a note
 * refuses (`SpentCoinsError`); it is never read as empty.
 */
import type { NetworkConfiguration } from '@leather.io/models';

import type { BroadcastOutcome } from '@shared/cat21/after-broadcast';
import { type SpentCoinRefusal, UNCONFIRMED_ASK_MS } from '@shared/cat21/spent-coin-refusals';
import {
  COIN_STANDINGS,
  type CoinStanding,
  type HeldAs,
  type SentOn,
  type SpendAttempt,
  type SpendOutcome,
  type StandingAnswer,
  type StandingQuestion,
  isFixedNetworkId,
  isOutpoint,
  isSentOn,
  isTxid,
  withSentOn,
  worstOf,
} from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';

import type { createOneAtATime } from './one-at-a-time';
import type { CoinQuestion, CoinSpend, CoinSpender } from './outspend-read';

const SPENT_COINS_KEY = 'cat21:spent-coins';

/** How long a coin's last note stands before the network's answer may free it. */
export const RELEASE_MS = 10 * 60_000;

/** How far apart the two answers that free a coin are at least. */
export const SECOND_LOOK_MS = 60_000;

/**
 * What became of a try. `replaced`: another one of its line was sent after it. It can
 * still go through, but is not sent again. `refused`: it cannot, and holds nothing.
 * `freed`: the network freed this coin, which says nothing for sure about the transaction.
 */
type NoteOutcome = SpendOutcome | 'replaced' | 'refused' | 'freed';

interface SpendNote {
  /** The try's id. */
  id: string;
  txid: string;
  accountId: string;
  /** Milliseconds since the epoch, when the note was written. */
  at: number;
  outcome: NoteOutcome;
  /** The id of its line, the same for all transactions that replace one another. */
  line: string;
  /** The node surely did not take this try, but another transaction holds the coin. */
  isTurnedDown?: true;
}

/** The network's last answer about a coin, and since when it says so. */
interface NetworkAnswer {
  spend: CoinSpend;
  since: number;
  at: number;
}

interface SpentCoin {
  network: SpendAttempt['network'];
  /** Where its transactions were sent, each network with its server once. */
  sentOn: SentOn[];
  notes: SpendNote[];
  answer: NetworkAnswer | null;
  /**
   * The ids of the transactions that held it when the network freed it; empty for a coin that
   * never was. A coin with neither note nor answer is free.
   */
  freedFrom: string[];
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
  /** Asks the server of `sentOn` what became of the coin; rejects when it cannot tell. */
  readSpend(sentOn: SentOn, question: CoinQuestion): Promise<CoinSpend>;
  /** Asks a server who spends each coin; one it does not answer for is missing. */
  readSpenders(
    bitcoinUrl: string,
    outpoints: readonly string[]
  ): Promise<ReadonlyMap<string, CoinSpender | null>>;
  /** The network stored under this id. */
  networkOf(id: string): Promise<NetworkConfiguration | undefined>;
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
    (value.outcome === 'sent' ||
      value.outcome === 'unclear' ||
      value.outcome === 'replaced' ||
      value.outcome === 'refused' ||
      value.outcome === 'freed') &&
    typeof value.line === 'string' &&
    (value.isTurnedDown === undefined || value.isTurnedDown === true)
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
    Array.isArray(value.sentOn) &&
    value.sentOn.length > 0 &&
    value.sentOn.every(isSentOn) &&
    Array.isArray(value.notes) &&
    value.notes.every(isSpendNote) &&
    isAnswer(value.answer) &&
    Array.isArray(value.freedFrom) &&
    value.freedFrom.every(isTxid) &&
    (value.notes.length > 0 || value.answer !== null || value.freedFrom.length > 0)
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

/** The notes that keep the coin from being spent. */
function holdingNotes({ notes }: Pick<SpentCoin, 'notes'>): SpendNote[] {
  return notes.filter(({ outcome }) => outcome !== 'refused' && outcome !== 'freed');
}

/** Whether `txid` spends the coin and may be sent again. */
function maySendAgain(coin: SpentCoin, txid: string): boolean {
  return holdingNotes(coin).some(note => note.txid === txid && note.outcome !== 'replaced');
}

/** What became of the transaction that holds the coin; null when none does. */
function outcomeOf(coin: SpentCoin): SpendOutcome | null {
  if (isSpentOnNetwork(coin)) return 'sent';
  const notes = holdingNotes(coin);
  if (notes.length === 0 && !coin.answer) return null;
  // One clear broadcast is enough: the coin is spent, whatever became of another.
  return notes.some(({ outcome }) => outcome !== 'unclear') ? 'sent' : 'unclear';
}

/**
 * What the notes say about a coin for the transaction `txid`; `free` when they hold it
 * for no other one.
 */
function notedStanding(coin: SpentCoin, txid: string | null): CoinStanding {
  if (maySendAgain(coin, txid ?? '')) return 'free';
  const outcome = outcomeOf(coin);
  if (outcome === 'sent') return coin.answer?.spend === 'confirmed' ? 'spent-in-block' : 'spent';
  if (outcome) return 'signed-before';
  return coin.freedFrom.every(earlier => earlier === txid) ? 'free' : 'freed';
}

/** The id of the line that has `txid` on `network`; null when nobody noted it there. */
function lineOf(
  coins: SpentCoinMap,
  network: SpendAttempt['network'],
  txid: string | null
): string | null {
  for (const coin of coins.values()) {
    const note = coin.network === network && coin.notes.find(note => note.txid === txid);
    if (note) return note.line;
  }
  return null;
}

/** A transaction that can still go through: the coins it spends, and what became of it. */
interface LineMember {
  outpoints: Set<string>;
  outcome: SpendOutcome;
}

/** Every transaction of `lines` that can still go through, by its txid. */
function membersOf(coins: SpentCoinMap, lines: ReadonlySet<string>): Map<string, LineMember> {
  const members = new Map<string, LineMember>();
  for (const [outpoint, coin] of coins) {
    for (const { txid, line, outcome } of coin.notes) {
      if (!lines.has(line) || outcome === 'refused') continue;
      const known = members.get(txid);
      members.set(txid, {
        outpoints: new Set(known?.outpoints).add(outpoint),
        outcome:
          outcome === 'unclear' || outcome === 'freed' ? (known?.outcome ?? 'unclear') : 'sent',
      });
    }
  }
  return members;
}

/**
 * Why `attempt` cannot join `lines` to replace what is in them, or null. It can when it
 * shares a coin with every member that can still go through: one it shares none with
 * could go through beside it.
 */
function refusalToJoin(
  coins: SpentCoinMap,
  lines: ReadonlySet<string>,
  attempt: SpendAttempt
): HoldRefusal | null {
  for (const coin of coins.values()) {
    const isOfLine = holdingNotes(coin).some(({ line }) => lines.has(line));
    if (isOfLine && coin.answer?.spend === 'confirmed') return 'replaced-confirmed';
  }
  for (const [txid, { outpoints, outcome }] of membersOf(coins, lines)) {
    if (txid === attempt.txid) continue;
    if (!attempt.outpoints.some(outpoint => outpoints.has(outpoint))) return outcome;
  }
  return null;
}

/** How the coin is held by transactions outside `lines`. */
function heldBeyond(coin: SpentCoin, lines: ReadonlySet<string>): HeldAs | null {
  const notes = coin.notes.filter(({ line }) => !lines.has(line));
  // The last one it had was of the line: the transaction that is replaced holds it.
  if (holdingNotes({ ...coin, notes }).length === 0 && holdingNotes(coin).length > 0) return null;
  return heldAs({ ...coin, notes });
}

/** How the coin is held; null when it is not. */
function heldAs(coin: SpentCoin): HeldAs | null {
  const outcome = outcomeOf(coin);
  return outcome === 'unclear' && coin.answer?.spend === 'unspent' ? 'soon-free' : outcome;
}

function withNote(
  coins: SpentCoinMap,
  { id, txid, accountId, network, sentOn, outpoints }: SpendAttempt,
  { outcome, at, line, isTurnedDown }: Pick<SpendNote, 'outcome' | 'at' | 'line' | 'isTurnedDown'>
): void {
  for (const outpoint of outpoints) {
    const coin = coins.get(outpoint);
    const notes = (coin?.notes ?? []).filter(note => note.id !== id);
    const answer = coin && isSpentOnNetwork(coin) ? coin.answer : null;
    coins.set(outpoint, {
      network,
      // A server of another chain knows nothing of what was sent on this one.
      sentOn: withSentOn(coin?.network === network ? coin.sentOn : [], sentOn),
      notes: [
        ...notes,
        { id, txid, accountId, at, outcome, line, ...(isTurnedDown ? { isTurnedDown } : {}) },
      ],
      answer,
      freedFrom: coin?.freedFrom ?? [],
    });
  }
}

/** Changes every note `change` has another one for. */
function changeNotes(coins: SpentCoinMap, change: (note: SpendNote) => SpendNote): void {
  for (const [outpoint, coin] of coins) {
    coins.set(outpoint, { ...coin, notes: coin.notes.map(change) });
  }
}

/** Forgets the lines that are over, and every coin nothing is known of any more. */
function forgetEnded(coins: SpentCoinMap): void {
  const held = new Set([...coins.values()].flatMap(holdingNotes).map(({ line }) => line));
  for (const [outpoint, coin] of coins) {
    const notes = coin.notes.filter(({ line }) => held.has(line));
    if (notes.length > 0 || coin.answer || coin.freedFrom.length > 0)
      coins.set(outpoint, { ...coin, notes });
    else coins.delete(outpoint);
  }
}

/** Why a transaction gets no note: how another one holds a coin, or it replaces one in a block. */
export type HoldRefusal = HeldAs | 'replaced-confirmed';

/** Session records by their keys, which go with the notes. */
export interface AlsoStored {
  entries: Record<string, unknown>;
  /** What they are again when `lastLook` refuses. */
  ifRefused?: Record<string, unknown>;
}

interface HoldOptions {
  /** The transaction this one replaces on purpose. */
  replacedTxid?: string | null;
  /** Whether a coin may be held twice whose other transaction is not known to be out. */
  mayShareUnclear?: boolean;
  assertMayHold?(): Promise<void>;
  /** Read in the same step, right before the write; see `hold`. */
  alsoStore?(): Promise<AlsoStored>;
  /** Asked once the notes are written, as the last thing; see `hold`. */
  lastLook?(): Promise<void>;
}

/** The coins of a list this wallet's transactions touched. */
export interface TouchedCoins {
  /** Not to be spent, and how each is held. */
  held: ReadonlyMap<string, HeldAs>;
  /** Held once and free again: chosen after all others, and never by the agent. */
  freed: ReadonlySet<string>;
}

export function createSpentCoins({
  area,
  inTurn,
  now,
  readSpend,
  readSpenders,
  networkOf,
}: SpentCoinsDeps) {
  /** The tries `lastLook` refused whose note the storage did not let go: they never went out. */
  const refusedAtLast = new Set<string>();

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

  /** Who spends the coins on the network `networkId`; without an answer none is in it. */
  async function spendersOf(
    outpoints: string[],
    networkId: string
  ): Promise<ReadonlyMap<string, CoinSpender | null>> {
    if (outpoints.length === 0) return new Map();
    try {
      const network = await networkOf(networkId);
      if (!network) throw new Error('The wallet has no such network');
      return await readSpenders(network.chain.bitcoin.bitcoinUrl, outpoints);
    } catch (err) {
      logger.error('Who spends the coins of a request could not be asked', err);
      return new Map();
    }
  }

  /** Whether the network is to be asked: the last note and the last answer are old enough. */
  function isDue({ notes, answer }: SpentCoin): boolean {
    if (!notes.every(({ at }) => now() - at >= RELEASE_MS)) return false;
    if (!answer) return holdingNotes({ notes }).length > 0;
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

  /** The earliest time two answers of the network can have freed the coin. */
  function freeAt({ notes, answer }: SpentCoin): number {
    const from = Math.max(now(), ...notes.map(({ at }) => at + RELEASE_MS));
    if (answer?.spend === 'unspent') return Math.max(from, answer.since + SECOND_LOOK_MS);
    const firstLook = answer ? Math.max(from, answer.at + UNCONFIRMED_ASK_MS) : from;
    return firstLook + SECOND_LOOK_MS;
  }

  /** The coin as the network's answer leaves it. */
  function answered(coin: SpentCoin, spend: CoinSpend): SpentCoin {
    const at = now();
    const isSecond = spend === 'unspent' && coin.answer?.spend === 'unspent';
    const since = isSecond && coin.answer ? coin.answer.since : at;
    if (!isSecond || at - since < SECOND_LOOK_MS) return { ...coin, answer: { spend, since, at } };
    const heldFor = holdingNotes(coin).map(({ txid }) => txid);
    return {
      ...coin,
      notes: coin.notes.map(note =>
        note.outcome === 'refused' ? note : { ...note, outcome: 'freed' }
      ),
      answer: null,
      freedFrom: [...new Set([...coin.freedFrom, ...heldFor])],
    };
  }

  /**
   * What became of a coin by the word of every server its transactions were sent to: a spend
   * one of them names is enough, "unspent" takes all. Rejects when one of them said nothing
   * and no other named a spend.
   */
  async function spendOfCoin({ sentOn }: SpentCoin, question: CoinQuestion): Promise<CoinSpend> {
    const answers = await Promise.allSettled(sentOn.map(where => readSpend(where, question)));
    const spends = answers.flatMap(answer => (answer.status === 'fulfilled' ? answer.value : []));
    if (spends.includes('confirmed')) return 'confirmed';
    if (spends.includes('unconfirmed')) return 'unconfirmed';
    for (const answer of answers) if (answer.status === 'rejected') throw answer.reason;
    return 'unspent';
  }

  /** Asks the network about a coin that is due, and keeps the answer. */
  async function askNetwork(outpoint: string, asked: SpentCoin): Promise<void> {
    let spend: CoinSpend;
    try {
      spend = await spendOfCoin(asked, {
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
      forgetEnded(coins);
      await write(coins);
    });
  }

  return {
    /**
     * Notes the coins of a transaction before it is sent, in one step with the
     * check that no other transaction holds one of them. Answers how that other one
     * holds it, or null once every note is stored; with an answer nothing
     * is noted. The same transaction may always be sent again. One that replaces
     * another on purpose (`replacedTxid`) joins its line and may spend the coins of that
     * line, when it shares a coin with each member that can still go through, and no
     * other. The name of a transaction nobody noted on this network says nothing. One a site
     * gets signed may share a coin with a transaction not known to be out
     * (`mayShareUnclear`). A note the storage does not take rejects: nothing may be sent.
     *
     * `assertMayHold` is asked in the same step, right before the write; when it
     * rejects, so does this, and nothing is written. `alsoStore` goes out in the
     * one call that writes the notes, so both are stored or neither is.
     *
     * `lastLook` is asked in the same step after the write, so nothing is waited for
     * between it and what the caller does next. When it rejects, so does this, and the
     * notes are again what they were, and so is what `alsoStore` names in `ifRefused`; the
     * rest of what it wrote stays.
     */
    hold(
      attempt: SpendAttempt,
      {
        replacedTxid = null,
        mayShareUnclear = false,
        assertMayHold,
        alsoStore,
        lastLook,
      }: HoldOptions = {}
    ): Promise<HoldRefusal | null> {
      return inTurn(async () => {
        const coins = await load();
        const before = structuredClone(coins);
        const own = lineOf(coins, attempt.network, attempt.txid);
        const isReplacement = replacedTxid !== attempt.txid;
        const replaced = isReplacement ? lineOf(coins, attempt.network, replacedTxid) : null;
        const lines = new Set([replaced, own].filter(line => line !== null));
        // One whose own notes still stand is of its line already. Any other one joins it, also
        // one that was refused and comes again without a name.
        const isMember = attempt.outpoints.some(outpoint => {
          const coin = coins.get(outpoint);
          return coin && maySendAgain(coin, attempt.txid);
        });
        const refusal = replaced === null && isMember ? null : refusalToJoin(coins, lines, attempt);
        if (refusal) return refusal;
        const taken = attempt.outpoints.flatMap(outpoint => {
          const coin = coins.get(outpoint);
          if (!coin || maySendAgain(coin, attempt.txid)) return [];
          return (replaced === null ? heldAs(coin) : heldBeyond(coin, lines)) ?? [];
        });
        if (taken.includes('sent')) return 'sent';
        if (!mayShareUnclear && taken.length > 0) return worstOf(taken);
        await assertMayHold?.();
        // The whole line takes the id of its latest try, so one that is in two lines makes them one.
        const line = attempt.id;
        changeNotes(coins, note => (lines.has(note.line) ? { ...note, line } : note));
        withNote(coins, attempt, { outcome: 'unclear', at: now(), line });
        const also = await alsoStore?.();
        await write(coins, also?.entries);
        try {
          await lastLook?.();
        } catch (refusal) {
          await write(before, also?.ifRefused).catch(() => void refusedAtLast.add(attempt.id));
          throw refusal;
        }
        return null;
      });
    },

    /**
     * Keeps what became of a try. It never rejects, since the transaction may be out: a
     * change the storage does not take leaves the note from before the request.
     * `isTurnedDown`: the node surely did not take this try, also where its coins stay out.
     */
    async settle(
      attempt: SpendAttempt,
      outcome: BroadcastOutcome,
      {
        replacedTxid = null,
        isTurnedDown = false,
      }: Pick<HoldOptions, 'replacedTxid'> & { isTurnedDown?: boolean } = {}
    ): Promise<void> {
      try {
        await inTurn(async () => {
          const coins = await load();
          const earlier = attempt.outpoints
            .flatMap(outpoint => coins.get(outpoint)?.notes ?? [])
            .find(({ id }) => id === attempt.id);
          const line = earlier?.line ?? attempt.id;
          // One of its line was sent meanwhile: its own late answer changes nothing about that.
          const isReplaced = earlier?.outcome === 'replaced' && outcome !== 'refused';
          withNote(coins, attempt, {
            outcome: isReplaced ? 'replaced' : outcome,
            at: now(),
            line,
            isTurnedDown: isTurnedDown || undefined,
          });
          if (outcome === 'sent' && replacedTxid !== null && !isReplaced) {
            changeNotes(coins, note =>
              note.line === line &&
              note.txid !== attempt.txid &&
              note.outcome !== 'refused' &&
              note.outcome !== 'freed'
                ? { ...note, outcome: 'replaced' }
                : note
            );
          }
          forgetEnded(coins);
          await write(coins);
        });
      } catch (err) {
        logger.error('What became of a broadcast was not stored; its coins stay out', err);
      }
    },

    /**
     * Whether a site may have `outpoints` signed for the transaction `txid`, worst answer
     * first. Who spends a coin is asked at the server of the network the request is for,
     * whoever made that transaction; a coin it does not answer for is `unchecked`, never
     * free. Where a coin's own transaction was sent is asked about one whose
     * other transaction may not be out, also when it has freed the coin once: that
     * transaction can still come. No answer is kept. Rejects when the notes cannot be
     * read, or a server it was sent to does not answer.
     */
    async standingOf({ outpoints, txid, networkId }: StandingQuestion): Promise<StandingAnswer> {
      const coins = await inTurn(load);
      const noted = outpoints.map(outpoint => {
        const coin = coins.get(outpoint);
        return { outpoint, coin, standing: coin ? notedStanding(coin, txid) : 'free' };
      });
      // A sent one is held already; whether a block has it is still to be told.
      function isAskedHere({ standing }: (typeof noted)[number]) {
        return standing === 'free' || standing === 'spent';
      }
      const asked = spendersOf(
        noted.filter(isAskedHere).map(({ outpoint }) => outpoint),
        networkId
      );
      const unchecked: string[] = [];
      const standings = await Promise.all(
        noted.map(async (one): Promise<CoinStanding> => {
          const { outpoint, coin, standing } = one;
          if (isAskedHere(one)) {
            const spender = (await asked).get(outpoint);
            if (standing === 'spent') return spender?.isConfirmed ? 'spent-in-block' : 'spent';
            if (spender === undefined) unchecked.push(outpoint);
            if (!spender || spender.txid === txid) return 'free';
            return spender.isConfirmed ? 'spent-in-block' : 'spent';
          }
          if (!coin || standing === 'spent-in-block') return standing;
          const spentBy = [...coin.notes.map(note => note.txid), ...coin.freedFrom];
          const spend = await spendOfCoin(coin, { outpoint, spentBy });
          if (spend === 'unspent') return standing;
          return spend === 'confirmed' ? 'spent-in-block' : 'spent';
        })
      );
      return {
        standing: COIN_STANDINGS.find(standing => standings.includes(standing)) ?? 'free',
        unchecked,
      };
    },

    /**
     * Whether a try of this very transaction may have gone out, on any network. It asks for
     * the transaction, not for its coins: a coin the network freed says nothing about that,
     * and neither does a later try the node turned down. It reads what is stored now, without a
     * turn, so that a signature waits for no other send: a try is noted before it leaves.
     * Rejects when that cannot be known.
     */
    async mayBeOut(txid: string): Promise<boolean> {
      const coins = await load();
      return [...coins.values()].some(
        ({ notes, freedFrom }) =>
          freedFrom.includes(txid) ||
          holdingNotes({ notes }).some(
            note => note.txid === txid && !note.isTurnedDown && !refusedAtLast.has(note.id)
          )
      );
    },

    /**
     * When the last of `outpoints` may be free again of the transaction `txid`, in
     * milliseconds since the epoch: `free` when it holds none any more, `replaced` when
     * another one of its line was sent after it.
     */
    async releaseOf(
      txid: string,
      outpoints: readonly string[]
    ): Promise<number | 'free' | 'replaced'> {
      const coins = await inTurn(load);
      const held = outpoints.flatMap(outpoint => {
        const coin = coins.get(outpoint);
        const own = coin && holdingNotes(coin).find(note => note.txid === txid);
        return coin && own ? [{ coin, own }] : [];
      });
      if (held.some(({ own }) => own.outcome === 'replaced')) return 'replaced';
      if (held.length === 0) return 'free';
      return Math.max(...held.map(({ coin }) => freeAt(coin)));
    },

    /** Whether the storage did not let the note of a try go that `lastLook` refused. */
    hasNoteLeft(attemptId: string): boolean {
      return refusedAtLast.has(attemptId);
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
        else if (coin.freedFrom.length > 0) freed.add(outpoint);
      }
      return { held, freed };
    },
  };
}
