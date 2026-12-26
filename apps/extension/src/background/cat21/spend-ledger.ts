/**
 * The agent's spend ledger: what each account spent on the current UTC day,
 * which the daily cap (HARD RULE #12) is checked against (B-31, plan "The
 * background runs the agent, without a popup").
 *
 * It lives in its own key, `chrome.storage.local['cat21:spend-ledger']`, with
 * the service worker as its only writer: one ledger instance, created by the
 * background (pinned by the architecture spec). The popup persists its whole
 * redux root at every change, so a total kept there would be overwritten by any
 * open popup with its older copy; the popup books through the service worker
 * and only reads. Sign-out (`clearChromeStorage`) removes or empties every other
 * key and never writes this one.
 *
 * The API can only add: `book` and `bookIfAllowed` take a whole number of sats
 * above zero and at most the 21 million bitcoin there can be; nothing lowers,
 * resets or sets a total. A new UTC day starts at zero; the day only moves
 * forward, so a clock set back keeps the stored day and its total. A clock that
 * ran ahead and is corrected keeps that later day, and every booking until then
 * counts against it: spending stops early, never late. Bookings run one at a
 * time: `bookIfAllowed` reads the total, asks the caller's check, books, writes
 * and reads the write back, all before the caller signs. A write that fails or
 * does not read back as booked refuses (`persist-failed`), and a stored ledger
 * of the wrong shape refuses (`RecordDamagedError`) instead of being read as empty:
 * nothing is signed on a total that is not stored as booked. Every call to storage
 * and the caller's check end in time, so no booking holds up what comes after it. A
 * write without an answer may still land later: until it is answered nothing more is
 * booked, so it takes no later booking away, and what landed counts.
 *
 * A ledger of the wrong shape: what was spent today is not known any more, so it is
 * marked in a key of its own with the latest of today and every day still readable in
 * it. The ledger stays locked for the marked day and all of the next, also if a
 * readable ledger lies under its key by then. After that no booking of the damaged
 * ledger can belong to the current day, and a new one begins, in one write with the
 * end of the mark. A mark that cannot be read counts as set today. A mark that could not
 * be stored is set by a later read, on that day or a later one, so its day names the
 * earliest end; while an earlier write is unanswered, nothing is named. Once the lock is
 * over every spend counts again: while the new ledger cannot be stored, each is refused
 * (`persist-failed`).
 *
 * Only a value that was read is damaged: storage that does not answer marks nothing.
 *
 * Residual risk, accepted: `chrome.storage.local` is writable from every
 * extension context, content scripts included, so a defect in one could
 * overwrite the ledger; web pages cannot reach it. `chrome.storage.session`
 * would keep content scripts out but loses its entries when the browser
 * restarts, which would reset the cap. The architecture spec pins that no
 * content-script or inpage module names the ledger key. The same residual
 * risk covers a context that removes the key: the next read carries over
 * again, from an `agentPolicy.spentToday` the popup no longer books, so that
 * day's cap falls back to the older value. Removing the extension starts a new
 * ledger; nothing inside the browser can keep a total across that.
 *
 * Carry-over: while the ledger is absent, its first read takes, per account,
 * the popup's `agentPolicy.spentToday` of today (or of a later day the clock
 * already passed), and records that it carried over.
 */
import type { OpensAt } from '@shared/cat21/damaged-spend-record';
import { SPEND_LEDGER_DAMAGED_KEY, SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';
import { within } from '@shared/storage/within';

import type { OneAtATime } from './one-at-a-time';

const ROOT_KEY = 'persist:root';
/** How long one call to storage, or the caller's check, may take. */
const CALL_LIMIT_MS = 5_000;
const DAY_MS = 86_400_000;
/** 21 million bitcoin in sats: no booking or total can exceed what exists. */
const MAX_MONEY_SATS = 2_100_000_000_000_000;
/** `<fingerprint hex>:<account index>`, as the agent policy keys accounts. */
const ACCOUNT_ID = /^[0-9a-f]{8}:(0|[1-9]\d{0,8})$/u;

export type SpendLedgerFailure =
  | 'invalid-amount'
  | 'invalid-account'
  | 'over-limit'
  | 'persist-failed'
  | 'read-failed'
  | 'record-damaged';

export class SpendLedgerError extends Error {
  constructor(
    public readonly reason: SpendLedgerFailure,
    options?: { cause: unknown }
  ) {
    super(reason, options);
    this.name = 'SpendLedgerError';
  }
}

/** The ledger is damaged; `opensAt` is when a new one begins. */
export class RecordDamagedError extends SpendLedgerError {
  constructor(
    public readonly opensAt: OpensAt,
    options?: { cause: unknown }
  ) {
    super('record-damaged', options);
    this.name = 'RecordDamagedError';
  }
}

/** The lock of a damaged ledger is over, but the new ledger could not be stored. */
export class NewLedgerNotStoredError extends SpendLedgerError {
  constructor(options?: { cause: unknown }) {
    super('persist-failed', options);
    this.name = 'NewLedgerNotStoredError';
  }
}

interface LedgerEntry {
  dayKey: string;
  sats: number;
}

/** The day's spend beside one booking, and that booking; `own` is null when it is not known. */
export interface SpentBeside {
  others: number;
  own: number | null;
}

interface StoredLedger {
  accounts: Map<string, LedgerEntry>;
}

interface LocalAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/** The UTC day of `now`, `YYYY-MM-DD`; the daily cap counts per UTC day. */
export function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A part of the stored state; what is there in another shape is not "nothing spent". */
function partOf(whole: unknown, name: string): unknown {
  if (whole === undefined) return undefined;
  if (!isRecord(whole)) throw new SpendLedgerError('read-failed');
  return whole[name];
}

function isSats(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_MONEY_SATS
  );
}

function isBooking(value: unknown): value is number {
  return isSats(value) && value > 0;
}

function isEntry(value: unknown): value is LedgerEntry {
  return (
    isRecord(value) &&
    typeof value.dayKey === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/u.test(value.dayKey) &&
    isSats(value.sats)
  );
}

/** The total of `entry` on `today`: a stored later day (clock set back) still counts. */
function totalOn(entry: LedgerEntry | undefined, today: string): number {
  if (!entry) return 0;
  return entry.dayKey >= today ? entry.sats : 0;
}

function laterDay(a: string, b: string): string {
  return a > b ? a : b;
}

/** When a UTC day begins, or null for text that names no day of the calendar. */
function startOfDay(day: string): number | null {
  const start = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isNaN(start) || utcDayKey(new Date(start)) !== day ? null : start;
}

/** The latest day named anywhere in `values`, or `today` if that is later. */
function latestDayIn(values: unknown[], today: string): string {
  const named = JSON.stringify(values).match(/\d{4}-\d{2}-\d{2}/gu) ?? [];
  return named.filter(day => startOfDay(day) !== null).reduce(laterDay, today);
}

/** The stored ledger, or null for a value of any other shape. */
function decodeLedger(stored: unknown): StoredLedger | null {
  if (!isRecord(stored) || stored.carriedOver !== true || !isRecord(stored.accounts)) return null;
  const accounts = new Map<string, LedgerEntry>();
  for (const [accountId, entry] of Object.entries(stored.accounts)) {
    if (!ACCOUNT_ID.test(accountId) || !isEntry(entry)) return null;
    // As text it would read as an earlier or a later day.
    if (startOfDay(entry.dayKey) === null) return null;
    accounts.set(accountId, { dayKey: entry.dayKey, sats: entry.sats });
  }
  return { accounts };
}

/** The day a stored mark names, null without a mark, undefined for a mark that cannot be read. */
function decodeMark(stored: unknown): string | null | undefined {
  if (stored === undefined) return null;
  if (!isRecord(stored)) return undefined;
  if (stored.day === null) return null;
  return typeof stored.day === 'string' && startOfDay(stored.day) !== null ? stored.day : undefined;
}

/** The accounts with a booking of any day. It carries nothing over. */
export async function accountsWithSpend(local: Pick<LocalAreaLike, 'get'>): Promise<string[]> {
  const stored = (await local.get(SPEND_LEDGER_KEY))[SPEND_LEDGER_KEY];
  return isRecord(stored) && isRecord(stored.accounts) ? Object.keys(stored.accounts) : [];
}

export function createSpendLedger(deps: {
  local: LocalAreaLike;
  now(): Date;
  /** The order the bookings run in, shared with the saves of the limits they are checked against. */
  oneAtATime: OneAtATime;
}) {
  const { oneAtATime } = deps;
  /** The bookings that were given an id, in memory only: without one everything counts. */
  const named = new Map<string, LedgerEntry & { accountId: string }>();
  /** Whether storage has not answered a write yet. */
  let isWriteOpen = false;

  async function readKey(key: string): Promise<unknown> {
    try {
      return (await within(CALL_LIMIT_MS, 'reading the ledger', deps.local.get(key)))[key];
    } catch (cause) {
      throw new SpendLedgerError('read-failed', { cause });
    }
  }

  /** Stores `items` in one call, never while an earlier write is still unanswered. */
  async function store(items: Record<string, unknown>): Promise<void> {
    if (isWriteOpen) throw new SpendLedgerError('persist-failed');
    function isAnswered() {
      isWriteOpen = false;
    }
    try {
      isWriteOpen = true;
      const landing = deps.local.set(items);
      landing.then(isAnswered, isAnswered);
      await within(CALL_LIMIT_MS, 'writing the ledger', landing);
    } catch (cause) {
      throw new SpendLedgerError('persist-failed', { cause });
    }
  }

  /**
   * Writes the ledger, with `beside` in the same call, and checks, by value, that what is
   * stored is what was booked.
   */
  async function write(ledger: StoredLedger, beside: Record<string, unknown> = {}): Promise<void> {
    await store({
      ...beside,
      [SPEND_LEDGER_KEY]: { carriedOver: true, accounts: Object.fromEntries(ledger.accounts) },
    });
    let stored: StoredLedger | null;
    try {
      stored = decodeLedger(await readKey(SPEND_LEDGER_KEY));
    } catch (cause) {
      throw new SpendLedgerError('persist-failed', { cause });
    }
    const same =
      stored !== null &&
      stored.accounts.size === ledger.accounts.size &&
      [...ledger.accounts].every(([accountId, entry]) => {
        const back = stored?.accounts.get(accountId);
        return back?.dayKey === entry.dayKey && back.sats === entry.sats;
      });
    if (!same) throw new SpendLedgerError('persist-failed');
  }

  async function carryOver(today: string): Promise<StoredLedger> {
    const policy = partOf(await readKey(ROOT_KEY), 'agentPolicy');
    const spent = partOf(policy, 'spentToday') ?? {};
    const accounts = new Map<string, LedgerEntry>();
    if (!isRecord(spent)) throw new SpendLedgerError('read-failed');
    for (const [accountId, old] of Object.entries(spent)) {
      if (!ACCOUNT_ID.test(accountId)) continue;
      if (!isEntry(old)) throw new SpendLedgerError('read-failed');
      if (old.dayKey >= today) accounts.set(accountId, { dayKey: old.dayKey, sats: old.sats });
    }
    const ledger = { accounts };
    await write(ledger);
    return ledger;
  }

  /**
   * Marks the ledger as damaged on `day`, which would end it at `opensAt`. Without the stored
   * mark that is the earliest it can end; an earlier write that may still land names no day.
   */
  async function mark(day: string, opensAt: number): Promise<void> {
    if (isWriteOpen) throw new RecordDamagedError(null);
    const earliest = { atLeast: opensAt };
    let stored: string | null | undefined;
    try {
      await store({ [SPEND_LEDGER_DAMAGED_KEY]: { day } });
      stored = decodeMark(await readKey(SPEND_LEDGER_DAMAGED_KEY));
    } catch (cause) {
      throw new RecordDamagedError(earliest, { cause });
    }
    if (stored !== day) throw new RecordDamagedError(earliest);
  }

  /**
   * Ends the mark in one write with the ledger that counts from now on. The day it begins
   * on is counted, so a write that fails refuses, for a person too.
   */
  async function beginAgain(ledger: StoredLedger): Promise<StoredLedger> {
    let marked: string | null | undefined;
    try {
      await write(ledger, { [SPEND_LEDGER_DAMAGED_KEY]: { day: null } });
      marked = decodeMark(await readKey(SPEND_LEDGER_DAMAGED_KEY));
    } catch (cause) {
      throw new NewLedgerNotStoredError({ cause });
    }
    if (marked !== null) throw new NewLedgerNotStoredError();
    return ledger;
  }

  async function read(now: Date): Promise<StoredLedger> {
    const today = utcDayKey(now);
    const storedMark = await readKey(SPEND_LEDGER_DAMAGED_KEY);
    const stored = await readKey(SPEND_LEDGER_KEY);
    const ledger = stored === undefined ? null : decodeLedger(stored);
    const isDamaged = stored !== undefined && ledger === null;
    let markedDay = decodeMark(storedMark);
    if (markedDay === null && !isDamaged) return ledger ?? carryOver(today);
    if (markedDay === null || markedDay === undefined) {
      const named = latestDayIn([storedMark, stored], today);
      const found = startOfDay(named);
      if (found === null) throw new RecordDamagedError(null);
      await mark(named, found + 2 * DAY_MS);
      markedDay = named;
    }
    const marked = startOfDay(markedDay);
    if (marked === null) throw new RecordDamagedError(null);
    const opensAt = marked + 2 * DAY_MS;
    if (now.getTime() < opensAt) throw new RecordDamagedError(opensAt);
    return beginAgain(ledger ?? { accounts: new Map() });
  }

  async function addTo(
    ledger: StoredLedger,
    accountId: string,
    sats: number,
    today: string,
    bookingId?: string
  ): Promise<number> {
    const entry = ledger.accounts.get(accountId);
    const total = totalOn(entry, today) + sats;
    if (!isSats(total)) throw new SpendLedgerError('invalid-amount');
    const accounts = new Map(ledger.accounts);
    const dayKey = laterDay(entry?.dayKey ?? today, today);
    accounts.set(accountId, { dayKey, sats: total });
    await write({ accounts });
    if (bookingId !== undefined) named.set(bookingId, { accountId, dayKey, sats });
    return total;
  }

  function bookIfAllowed(
    accountId: string,
    sats: unknown,
    allow: (spentToday: number, sats: number) => Promise<boolean>,
    bookingId?: string,
    whileDamaged?: (damage: RecordDamagedError) => Promise<void>
  ): Promise<number | null> {
    if (!ACCOUNT_ID.test(accountId)) {
      return Promise.reject(new SpendLedgerError('invalid-account'));
    }
    if (!isBooking(sats)) return Promise.reject(new SpendLedgerError('invalid-amount'));
    return oneAtATime(async () => {
      const now = deps.now();
      const today = utcDayKey(now);
      let ledger: StoredLedger;
      try {
        ledger = await read(now);
      } catch (err) {
        if (!whileDamaged || !(err instanceof RecordDamagedError)) throw err;
        await within(CALL_LIMIT_MS, 'checking a spend without the ledger', whileDamaged(err));
        return null;
      }
      if (isWriteOpen) throw new SpendLedgerError('persist-failed');
      const spent = totalOn(ledger.accounts.get(accountId), today);
      // An answer that comes later books nothing.
      if (!(await within(CALL_LIMIT_MS, 'checking the limits', allow(spent, sats)))) {
        throw new SpendLedgerError('over-limit');
      }
      return addTo(ledger, accountId, sats, today, bookingId);
    });
  }

  return {
    /** What `accountId` spent on the current UTC day. */
    spentToday(accountId: string): Promise<number> {
      if (!ACCOUNT_ID.test(accountId)) {
        return Promise.reject(new SpendLedgerError('invalid-account'));
      }
      return oneAtATime(async () => {
        const now = deps.now();
        return totalOn((await read(now)).accounts.get(accountId), utcDayKey(now));
      });
    },

    /**
     * Today's total of `accountId` without the booking `bookingId`, and what that one booked.
     * It is found by its id alone. One the total does not hold, booked on another day, takes
     * nothing away from it, and an unknown one says so with `own: null`.
     */
    spentBeside(accountId: string, bookingId: string): Promise<SpentBeside> {
      if (!ACCOUNT_ID.test(accountId)) {
        return Promise.reject(new SpendLedgerError('invalid-account'));
      }
      return oneAtATime(async () => {
        const now = deps.now();
        const today = utcDayKey(now);
        const entry = (await read(now)).accounts.get(accountId);
        const total = totalOn(entry, today);
        const booking = named.get(bookingId);
        if (booking?.accountId !== accountId) return { others: total, own: null };
        const isHeld = entry?.dayKey === booking.dayKey && total >= booking.sats;
        return { others: isHeld ? total - booking.sats : total, own: booking.sats };
      });
    },

    /** Adds `sats` to today's total of `accountId` and returns the new total. */
    book(accountId: string, sats: unknown): Promise<number | null> {
      return bookIfAllowed(accountId, sats, () => Promise.resolve(true));
    },

    /**
     * Books `sats` only if `allow(spentToday, sats)` says so, both in one step,
     * so no other booking runs in between; refuses with `over-limit` otherwise.
     * `spentBeside` finds the booking again by `bookingId`.
     * A damaged ledger books nothing and refuses, unless `whileDamaged` is given and,
     * asked in the same step, lets the spend go on without it: then the answer is null.
     */
    bookIfAllowed,
  };
}

export type SpendLedger = ReturnType<typeof createSpendLedger>;
