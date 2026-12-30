/**
 * The spending limits of the accounts, in their own key (`AGENT_LIMITS_KEY`) with the
 * service worker as the only writer: one instance, created by the background (pinned
 * by the architecture spec). The pages ask it over `CAT21_LIMITS_PORT`.
 *
 * Saving: write, read back, and only then say `stored`; any other answer says only
 * what was read. A save compares the stored limits with those its form was opened
 * with; when they are neither those nor the new ones, nothing is stored and the answer
 * carries them. Turning agent mode off never waits for any of that, whether a form saves
 * it or a button asks for it: `turningOffAtOnce` is the one way. It writes off beside the
 * limits (`agentModeOffKey`) at once and without a read, off counts from that moment, and
 * it stays until limits with agent mode on were saved and read back. When it cannot be
 * stored, this service worker keeps it, `AGENT_MODE_OFF_KEY` holds it for the next one
 * while the browser is open, and every read tries again to store it: the hold ends once
 * off is stored and read back. A save that turns agent mode on and does not end the hold
 * stores off beside its limits. Limits that name no action are saved as off: to the SDK
 * an empty list means every action.
 *
 * A save shares its order with the spend ledger's bookings (`oneAtATime`), so the
 * limits a booking is checked against hold until it is booked. A read takes no turn:
 * the ledger's own step reads. The limits, their mark and the entries for off come out
 * of one call to storage, and a read that began before a change starts again.
 *
 * Every call to storage ends in time, so no step holds up the next one. A write without
 * an answer may still land later, on top of a newer one. So each write of the limits has
 * a revision of its own: one that was given up is not read as the limits, what was read
 * back last counts in its place and is written once more. The entries for off are put
 * right the same way, and off counts meanwhile. This lasts as long as the service worker.
 *
 * Moving in: while `AGENT_LIMITS_MOVED_KEY` is absent, the first read or save takes
 * the limits from the redux root, once, with agent mode off for every account until
 * its limits are saved, and asks each person to check them (`toCheck`). Limits and
 * mark are one write. With the mark set the root is never read for limits, and limits
 * that are gone or of another shape read as `unreadable`: agent mode is off and
 * nothing is signed until the person saves them.
 *
 * Removing the wallet empties the limits and sets a new mark, and so does storing a new
 * wallet. A save that turns agent mode on takes the mark of its click along: at its turn it
 * stores nothing under another one. A write that meets
 * another mark than the one it read empties them again. The limits carry the mark they
 * belong to (`of`), so a write that lands under another one, whenever that is, reads as
 * limits that cannot be read. Whoever writes a mark writes the limits with it, in one write.
 */
import type { AgentPolicy } from 'ordpool-sdk/core';

import {
  type AccountLimits,
  type AgentLimits,
  type SavedLimits,
  isAgentModeOn,
  isSameLimits,
  isStringList,
  limitsOf,
} from '@shared/cat21/agent-limits';
import { readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';
import { logger } from '@shared/logger';
import {
  AGENT_LIMITS_KEY,
  AGENT_LIMITS_MOVED_KEY,
  AGENT_MODE_OFF_KEY,
  agentModeOffKey,
  noAgentLimits,
} from '@shared/storage/agent-limits-keys';
import { within } from '@shared/storage/within';

import type { OneAtATime } from './one-at-a-time';

const ROOT_KEY = 'persist:root';

/** How long one call to storage may take. */
const STORAGE_LIMIT_MS = 5_000;

interface AreaLike {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

interface AgentLimitsDeps {
  local: AreaLike;
  session: AreaLike;
  oneAtATime: OneAtATime;
  /** The accounts the spend ledger has a booking of. */
  accountsWithSpend(): Promise<string[]>;
}

/** What lies in storage: the limits, and the mark they were stored with. */
interface LimitsAndMark {
  stored: StoredLimits;
  mark: unknown;
}

interface MarkedLimits extends LimitsAndMark {
  /** The accounts with `agentModeOffKey` set. */
  off: string[];
}

interface StoredLimits {
  /** Names one write of the limits. */
  revision?: string;
  /** Each entry as it is stored: one that cannot be read stays as it is. */
  accounts: Record<string, unknown>;
  toCheck: string[];
  /** Limits of other accounts were there and could not be read. */
  othersUnreadable: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readKeys(area: AreaLike, keys: string | string[]): Promise<Record<string, unknown>> {
  return within(STORAGE_LIMIT_MS, 'reading the limits', area.get(keys));
}

async function readKey(area: AreaLike, key: string): Promise<unknown> {
  return (await readKeys(area, key))[key];
}

function write(area: AreaLike, items: Record<string, unknown>): Promise<void> {
  return within(STORAGE_LIMIT_MS, 'saving the limits', area.set(items));
}

/** The limits in `value`, which belong to the mark they are stored beside. */
function toStored(value: unknown, mark: unknown): StoredLimits {
  const isOfMark = isRecord(value) && typeof value.of === 'string' && value.of === mark;
  if (!isOfMark || !isRecord(value.accounts) || !isStringList(value.toCheck)) {
    return { accounts: {}, toCheck: [], othersUnreadable: true };
  }
  return {
    accounts: value.accounts,
    toCheck: value.toCheck,
    othersUnreadable: value.othersUnreadable === true,
  };
}

/** The mark limits can be stored under: the one that is there, or a new one when that is no text. */
function markFor(mark: unknown): string {
  return typeof mark === 'string' ? mark : crypto.randomUUID();
}

/** Whether two reads found the same mark; one that is no text belongs to no wallet. */
function isSameMark(one: unknown, other: unknown): boolean {
  return one === other || (typeof one !== 'string' && typeof other !== 'string');
}

/** The limits in the redux root, with agent mode off for every account. */
function fromRoot(root: unknown, withSpend: string[]): StoredLimits {
  if (root !== undefined && !isRecord(root)) throw new Error('the stored wallet cannot be read');
  const slice = root?.agentPolicy;
  const policies = isRecord(slice) ? slice.policies : slice;
  const accounts: Record<string, unknown> = {};
  for (const [accountId, entry] of Object.entries(isRecord(policies) ? policies : {})) {
    const limits = readStoredAgentPolicy(entry);
    accounts[accountId] = limits ? { ...limits, enabled: false } : entry;
  }
  const spent = isRecord(slice) && isRecord(slice.spentToday) ? Object.keys(slice.spentToday) : [];
  return {
    accounts,
    toCheck: [...new Set([...Object.keys(accounts), ...withSpend, ...spent])],
    othersUnreadable: policies !== undefined && !isRecord(policies),
  };
}

/** The limits as they count: agent mode is off where `isOff` says so. */
function asTheyCount(
  { stored, off }: MarkedLimits,
  isHeldOff: (accountId: string) => boolean
): AgentLimits {
  const accounts: AgentLimits['accounts'] = {};
  for (const [accountId, entry] of Object.entries(stored.accounts)) {
    const limits = readStoredAgentPolicy(entry);
    const isOff = off.includes(accountId) || isHeldOff(accountId);
    accounts[accountId] = limits ? { ...limits, enabled: limits.enabled && !isOff } : 'unreadable';
  }
  return {
    accounts,
    others: stored.othersUnreadable ? 'unreadable' : 'none',
    toCheck: stored.toCheck,
  };
}

/** One account's limits as they are stored, whatever is held for the browser's time. */
function storedFor(marked: MarkedLimits, accountId: string): AccountLimits {
  return limitsOf(
    asTheyCount(marked, () => false),
    accountId
  );
}

function holdsLimits({ accounts, othersUnreadable }: StoredLimits): boolean {
  return othersUnreadable === true || Object.keys(accounts).length > 0;
}

function asOff(limits: AccountLimits): AccountLimits {
  return typeof limits === 'string' ? limits : { ...limits, enabled: false };
}

export function createAgentLimits(deps: AgentLimitsDeps) {
  const { local, session, oneAtATime } = deps;
  let moving: Promise<void> | null = null;
  /** One entry for every turning off that is under way. */
  const turningOff: string[] = [];
  /**
   * Per account, whether `agentModeOffKey` was last read back as set. A click on off that
   * could not be read back counts as set too, and the next read has it stored.
   */
  const offAsStored = new Map<string, boolean>();
  /** The accounts whose off waits for its turn to be stored again. */
  const storingOffAgain = new Set<string>();
  /** `AGENT_MODE_OFF_KEY` as it was last read back. */
  let heldAsStored: string[] | null = null;
  /** The limits as they were last read back, with their mark. */
  let asStored: LimitsAndMark | null = null;
  /** Agent mode is stored as on, and that is not read back yet. */
  let ending: Promise<unknown> | null = null;
  /** The revisions and marks of writes that did not end well: they may land yet. */
  const givenUp = new Set<unknown>();
  let markSeen: unknown;
  /** Rises at every click on off and at every change that was stored. */
  let changes = 0;

  /** Runs `putRight` in its turn once a write that was given up has landed after all. */
  function onceLanded(landing: Promise<void>, putRight: () => Promise<void>): void {
    landing.then(
      () =>
        oneAtATime(putRight).catch((error: unknown) =>
          logger.error('Putting a late write of the limits right', error)
        ),
      // It never landed.
      () => undefined
    );
  }

  async function writeOff(accountId: string, isOff: boolean): Promise<void> {
    const landing = local.set({ [agentModeOffKey(accountId)]: isOff });
    try {
      await within(STORAGE_LIMIT_MS, 'saving agent mode', landing);
    } catch (error) {
      onceLanded(landing, async () => {
        const now = turningOff.includes(accountId) || offAsStored.get(accountId);
        if (now !== undefined && now !== isOff) await writeOff(accountId, now);
      });
      throw error;
    }
  }

  async function writeHeld(held: string[]): Promise<void> {
    const landing = session.set({ [AGENT_MODE_OFF_KEY]: held });
    try {
      await within(STORAGE_LIMIT_MS, 'holding agent mode off', landing);
    } catch (error) {
      onceLanded(landing, async () => {
        if (heldAsStored !== null) await writeHeld(heldAsStored);
      });
      throw error;
    }
  }

  function isGivenUp(value: unknown): boolean {
    return isRecord(value) && value.revision !== undefined && givenUp.has(value.revision);
  }

  /** The limits and the mark in `items`; for a write that was given up, those before it. */
  function asTheyStand(items: Record<string, unknown>): LimitsAndMark {
    const mark = items[AGENT_LIMITS_MOVED_KEY];
    if (asStored === null || !isGivenUp(items[AGENT_LIMITS_KEY])) {
      return { stored: toStored(items[AGENT_LIMITS_KEY], mark), mark };
    }
    if (mark === asStored.mark || givenUp.has(mark)) return asStored;
    // The wallet was removed since: its limits do not come back.
    return { stored: { accounts: {}, toCheck: [], othersUnreadable: false }, mark };
  }

  /** Stores off again for an account that storage does not say it of, in its turn. */
  function storeOffAgain(accountId: string): void {
    if (storingOffAgain.has(accountId)) return;
    storingOffAgain.add(accountId);
    oneAtATime(async () => {
      storingOffAgain.delete(accountId);
      const isHeld = (await readOff())(accountId);
      if (!isHeld && offAsStored.get(accountId) !== true) return;
      const isStored = await storeOff(accountId);
      if (isStored && isHeld) await endHold(accountId, await readMarked());
      if (!isStored && !isHeld) await tryToHoldOff(accountId);
    }).catch((error: unknown) => logger.error('Storing agent mode off again', error));
  }

  /** What was turned off belongs to the wallet that is gone, once the limits began anew. */
  function noteMark(mark: unknown): void {
    if (mark === markSeen) return;
    if (markSeen !== undefined) {
      // A write that landed late, not a removal.
      if (givenUp.has(mark)) return;
      offAsStored.clear();
      heldAsStored = null;
    }
    markSeen = mark;
  }

  /**
   * Whether the wallet that `mark` was read of is gone. The mark is read again: a save
   * that broke off may not have come to it.
   */
  async function isRemovedSince(mark: unknown): Promise<boolean> {
    try {
      noteMark(await readKey(local, AGENT_LIMITS_MOVED_KEY));
    } catch (error) {
      logger.error('Reading the mark of the limits', error);
    }
    return mark !== undefined && mark !== markSeen;
  }

  async function writeLimits(
    limits: StoredLimits,
    { mark, isNew }: { mark: string; isNew: boolean },
    putRight: () => Promise<void> = putLimitsRight
  ): Promise<void> {
    const revision = crypto.randomUUID();
    const landing = local.set({
      [AGENT_LIMITS_KEY]: { ...limits, of: mark, revision },
      ...(isNew ? { [AGENT_LIMITS_MOVED_KEY]: mark } : {}),
    });
    try {
      await within(STORAGE_LIMIT_MS, 'saving the limits', landing);
    } catch (error) {
      givenUp.add(revision);
      if (isNew) givenUp.add(mark);
      onceLanded(landing, putRight);
      throw error;
    }
  }

  function readLimitsAndMark(): Promise<Record<string, unknown>> {
    return readKeys(local, [AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY]);
  }

  /** Writes the limits that count over a write that landed late. It touches no entry for off. */
  async function putLimitsRight(): Promise<void> {
    const items = await readLimitsAndMark();
    if (asStored === null || !isGivenUp(items[AGENT_LIMITS_KEY])) return;
    const { stored, mark } = asTheyStand(items);
    const isMarkLate = givenUp.has(items[AGENT_LIMITS_MOVED_KEY]);
    const own = markFor(mark);
    await writeLimits(stored, { mark: own, isNew: isMarkLate });
    if ((await readKey(local, AGENT_LIMITS_MOVED_KEY)) !== own) {
      await write(local, noAgentLimits());
    }
  }

  async function moveIn(): Promise<void> {
    const withSpend = await within(
      STORAGE_LIMIT_MS,
      'reading the accounts that spent',
      deps.accountsWithSpend()
    );
    const limits = fromRoot(await readKey(local, ROOT_KEY), withSpend);
    /** A removal right before the write is overwritten by it, but the wallet is gone. */
    async function emptyIfRemoved() {
      const now = fromRoot(await readKey(local, ROOT_KEY), withSpend);
      if (holdsLimits(limits) && !holdsLimits(now)) await write(local, noAgentLimits());
    }
    // Removing the wallet sets the mark too, perhaps since the first look.
    if ((await readKey(local, AGENT_LIMITS_MOVED_KEY)) !== undefined) return;
    await writeLimits(limits, { mark: crypto.randomUUID(), isNew: true }, async () => {
      await putLimitsRight();
      if (asStored === null) await emptyIfRemoved();
    });
    if ((await readKey(local, AGENT_LIMITS_MOVED_KEY)) === undefined) {
      throw new Error('the limits are not stored');
    }
    await emptyIfRemoved();
  }

  /** All in one call to storage, so they belong together. */
  async function readMarked(askedFor: string[] = []): Promise<MarkedLimits> {
    const items = await readKeys(local, [
      AGENT_LIMITS_KEY,
      AGENT_LIMITS_MOVED_KEY,
      ...askedFor.map(agentModeOffKey),
    ]);
    if (items[AGENT_LIMITS_MOVED_KEY] === undefined) {
      // Reads that come together move in once.
      moving ??= moveIn().finally(() => {
        moving = null;
      });
      await moving;
      return readMarked(askedFor);
    }
    const { stored, mark } = asTheyStand(items);
    noteMark(mark);
    const accountIds = Object.keys(stored.accounts);
    // The entries for off are only known by the accounts, so they are asked for with them.
    if (accountIds.some(id => !askedFor.includes(id))) return readMarked(accountIds);
    // Anything but a clear no counts as off.
    const off = accountIds.filter(id => (items[agentModeOffKey(id)] ?? false) !== false);
    return { stored, off, mark };
  }

  /** Stores `next` in place of `before`, and answers what is there then. */
  async function store(next: StoredLimits, before: MarkedLimits): Promise<MarkedLimits> {
    asStored = { stored: before.stored, mark: before.mark };
    const mark = markFor(before.mark);
    await writeLimits(next, { mark, isNew: mark !== before.mark });
    const after = await readMarked();
    if (after.mark === mark) {
      asStored = { stored: after.stored, mark: after.mark };
      changes += 1;
      return after;
    }
    await write(local, noAgentLimits());
    throw new Error('the wallet was removed meanwhile');
  }

  /** The accounts agent mode is off for until the browser closes; another shape means all. */
  async function readOff(): Promise<(accountId: string) => boolean> {
    const off = await readKey(session, AGENT_MODE_OFF_KEY);
    if (off === undefined) return () => false;
    return accountId => !isStringList(off) || off.includes(accountId);
  }

  async function holdOff(
    accountId: string,
    isOff: boolean,
    accountIds: string[] = []
  ): Promise<void> {
    const off = await readKey(session, AGENT_MODE_OFF_KEY);
    const isDamaged = off !== undefined && !isStringList(off);
    // It holds every account off already.
    if (isDamaged && isOff) return;
    const before = isStringList(off) ? off : accountIds;
    const others = before.filter(id => id !== accountId);
    const held = isOff ? [...others, accountId] : others;
    await writeHeld(held);
    if ((await readOff())(accountId) !== isOff) throw new Error('agent mode off is not held');
    heldAsStored = held;
    changes += 1;
  }

  /** Off as far as this service worker knows, whatever a read of storage says. */
  function isOffHere(accountId: string): boolean {
    return (
      turningOff.includes(accountId) ||
      offAsStored.get(accountId) === true ||
      heldAsStored?.includes(accountId) === true
    );
  }

  async function readAll(): Promise<AgentLimits> {
    const before = changes;
    const isHeldOff = await readOff();
    const marked = await readMarked();
    if (ending !== null) await ending;
    if (changes !== before) return readAll();
    for (const accountId of Object.keys(marked.stored.accounts)) {
      const isOff = isHeldOff(accountId) || offAsStored.get(accountId) === true;
      if (isOff && isAgentModeOn(storedFor(marked, accountId))) storeOffAgain(accountId);
    }
    return asTheyCount(marked, id => isHeldOff(id) || isOffHere(id));
  }

  /** Stores `limits` for one account and reads them back. */
  async function storeFor(
    accountId: string,
    limits: AgentPolicy,
    before: MarkedLimits
  ): Promise<MarkedLimits> {
    const { stored } = before;
    const after = await store(
      {
        ...stored,
        accounts: { ...stored.accounts, [accountId]: limits },
        toCheck: stored.toCheck.filter(id => id !== accountId),
      },
      before
    );
    if (!isSameLimits(storedFor({ ...after, off: [] }, accountId), limits)) {
      throw new Error('the limits read back differ');
    }
    return after;
  }

  /**
   * Ends agent mode off beside limits that were read back. Until the end is read back
   * too, it is off, and a read waits for it: nothing tells a page of that moment.
   */
  async function endOff(accountId: string, after: MarkedLimits): Promise<void> {
    if (turningOff.includes(accountId)) return;
    if (!after.off.includes(accountId) && offAsStored.get(accountId) !== true) return;
    // Off until its end is read back, also when the write below lands late.
    offAsStored.set(accountId, true);
    await writeOff(accountId, false);
    const { off } = await readMarked();
    if (turningOff.includes(accountId)) return;
    if (off.includes(accountId)) throw new Error('agent mode is still off');
    offAsStored.set(accountId, false);
    changes += 1;
  }

  /** Ends the hold for the time the browser is open: the stored limits say it now. */
  function endHold(accountId: string, { stored }: MarkedLimits): Promise<void> {
    return holdOff(accountId, false, Object.keys(stored.accounts));
  }

  async function whileEnding(end: () => Promise<void>): Promise<void> {
    const work = end();
    ending = work.catch(() => undefined);
    try {
      await work;
    } finally {
      ending = null;
    }
  }

  /** Whether agent mode is held off now; a hold that fails is no reason to stop. */
  async function tryToHoldOff(accountId: string): Promise<boolean> {
    try {
      await holdOff(accountId, true);
      return true;
    } catch (error) {
      logger.error('Holding agent mode off', error);
      return false;
    }
  }

  /**
   * What a change that broke off has come to, read from storage. Only that is said, so it
   * holds for the next service worker too: what was given up is put right before the read,
   * and off that only this one knows of is stored again.
   */
  async function whatIsStored(
    accountId: string,
    asked: { limits: AgentPolicy | null; openedWith: AccountLimits; isHeldOff: boolean }
  ): Promise<SavedLimits> {
    const { limits, openedWith } = asked;
    const isTurningOn = limits?.enabled === true;
    let { isHeldOff } = asked;
    if (isTurningOn) {
      // A hold ends with the browser, and by then the limits may say on.
      if (isHeldOff || offAsStored.get(accountId) === true) await storeOff(accountId);
      if (isHeldOff) isHeldOff = await tryToHoldOff(accountId);
    } else {
      // Off counts from the click, whatever became of storing it.
      offAsStored.set(accountId, true);
    }
    const isTurningOff =
      !isTurningOn && (limits === null || (typeof openedWith === 'object' && openedWith.enabled));
    const notChecked = isTurningOff ? 'agent-mode-not-checked' : 'limits-not-checked';
    let marked: MarkedLimits;
    try {
      await putLimitsRight();
      marked = await readMarked();
      isHeldOff = (await readOff())(accountId);
    } catch (error) {
      logger.error('Reading the limits', error);
      return { outcome: isHeldOff ? 'agent-mode-off-for-now' : notChecked };
    }
    const now = storedFor(marked, accountId);
    const isOff = typeof now === 'string' || !now.enabled;
    if (limits === null ? isOff && now !== 'unreadable' : isSameLimits(now, limits)) {
      if (isOff || !(isHeldOff || isOffHere(accountId))) {
        asStored = { stored: marked.stored, mark: marked.mark };
        changes += 1;
        return { outcome: 'stored' };
      }
    }
    const areSaved =
      limits !== null && isSameLimits(storedFor({ ...marked, off: [] }, accountId), limits);
    if (areSaved && isOff) return { outcome: 'saved-agent-mode-stays-off' };
    if (areSaved && isHeldOff) return { outcome: 'saved-agent-mode-off-for-now' };
    if (isOff && limits !== null) return { outcome: 'agent-mode-stays-off' };
    if (isHeldOff) return { outcome: 'agent-mode-off-for-now' };
    if (isOff) return { outcome: notChecked };
    // Neither storage area took it: only this service worker knows.
    if (!isTurningOn) return { outcome: 'agent-mode-off-may-not-last' };
    // Another click turns it off right now.
    if (turningOff.includes(accountId)) return { outcome: 'changed', stored: asOff(now) };
    if (isOffHere(accountId)) return { outcome: notChecked };
    if (isSameLimits(now, openedWith)) return { outcome: 'old-limits-apply' };
    return { outcome: 'changed', stored: now };
  }

  /** Saves limits with agent mode on. */
  async function saveOn(
    accountId: string,
    limits: AgentPolicy,
    openedWith: AccountLimits,
    markAtClick: Promise<unknown>
  ): Promise<SavedLimits> {
    let isHeldOff = false;
    let mark: unknown;
    try {
      const wasOff = await readOff();
      isHeldOff = wasOff(accountId) || heldAsStored?.includes(accountId) === true;
      const before = await readMarked();
      ({ mark } = before);
      const shown = limitsOf(
        asTheyCount(before, id => wasOff(id) || isOffHere(id)),
        accountId
      );
      const isChanged = !isSameLimits(shown, openedWith) && !isSameLimits(shown, limits);
      if (isChanged || !isSameMark(mark, await markAtClick)) {
        return { outcome: 'changed', stored: shown };
      }
      const after = await storeFor(accountId, limits, before);
      await whileEnding(async () => {
        await endOff(accountId, after);
        if (isHeldOff) await endHold(accountId, before);
      });
      if (turningOff.includes(accountId)) return { outcome: 'changed', stored: asOff(limits) };
      return { outcome: 'stored' };
    } catch (error) {
      logger.error('Saving the limits', error);
      // What was held belongs to the wallet that is gone, once the limits began anew.
      const isGone = await isRemovedSince(mark);
      return whatIsStored(accountId, { limits, openedWith, isHeldOff: isHeldOff && !isGone });
    }
  }

  /** Off once more, now that no save is under way that could end it, and read back. */
  async function storeOff(accountId: string): Promise<boolean> {
    try {
      await writeOff(accountId, true);
      const key = agentModeOffKey(accountId);
      const items = await readKeys(local, [key, AGENT_LIMITS_MOVED_KEY]);
      if (items[key] !== true) throw new Error('agent mode off is not stored');
      noteMark(items[AGENT_LIMITS_MOVED_KEY]);
      offAsStored.set(accountId, true);
      changes += 1;
      return true;
    } catch (error) {
      logger.error('Turning agent mode off', error);
      return false;
    }
  }

  async function confirmOff(accountId: string): Promise<SavedLimits> {
    if (await storeOff(accountId)) return { outcome: 'stored' };
    const isHeldOff = await tryToHoldOff(accountId);
    return whatIsStored(accountId, { limits: null, openedWith: 'none', isHeldOff });
  }

  /** Saves limits with agent mode off, which is stored before they are. */
  async function saveOff(
    accountId: string,
    limits: AgentPolicy,
    openedWith: AccountLimits
  ): Promise<SavedLimits> {
    let isHeldOff = !(await storeOff(accountId)) && (await tryToHoldOff(accountId));
    try {
      isHeldOff = (await readOff())(accountId) || isHeldOff;
      const before = await readMarked();
      // This click has turned it off already, so the rest is compared.
      const shown = asOff(storedFor(before, accountId));
      const isChanged = !isSameLimits(shown, asOff(openedWith)) && !isSameLimits(shown, limits);
      const next = isChanged && typeof shown === 'object' ? shown : limits;
      await storeFor(accountId, next, before);
      if (isHeldOff) await endHold(accountId, before);
      if (isSameLimits(next, limits)) return { outcome: 'stored' };
      return { outcome: 'changed', stored: next };
    } catch (error) {
      logger.error('Saving the limits', error);
      return whatIsStored(accountId, { limits, openedWith, isHeldOff });
    }
  }

  /**
   * The one way agent mode is turned off. It is off for the account from the first
   * moment on, whatever else is under way: no save ends it and no booking goes by limits
   * with agent mode on. `step` has its turn and says what came of it.
   */
  async function turningOffAtOnce(
    accountId: string,
    step: () => Promise<SavedLimits>
  ): Promise<SavedLimits> {
    turningOff.push(accountId);
    changes += 1;
    try {
      await writeOff(accountId, true).catch((error: unknown) =>
        logger.error('Turning agent mode off', error)
      );
      return await oneAtATime(step);
    } finally {
      turningOff.splice(turningOff.indexOf(accountId), 1);
    }
  }

  return {
    /** Another number after every change this service worker knows of, stored or not. */
    changeCount: () => changes,

    /** The limits of every account as they count now. Fails when storage does not answer. */
    read: readAll,

    /** The limits of one account, for an agent call and for a booking. */
    async readFor(accountId: string): Promise<AccountLimits> {
      return limitsOf(await readAll(), accountId);
    },

    /** Saves the limits of one account; `openedWith` are those its form was opened with. */
    save(accountId: string, limits: AgentPolicy, openedWith: AccountLimits): Promise<SavedLimits> {
      if (isAgentModeOn(limits)) {
        const markAtClick = readMarked().then(({ mark }) => mark);
        // The save itself says at its turn that this read failed.
        markAtClick.catch(() => undefined);
        return oneAtATime(() => saveOn(accountId, limits, openedWith, markAtClick));
      }
      const off = { ...limits, enabled: false };
      return turningOffAtOnce(accountId, () => saveOff(accountId, off, openedWith));
    },

    /** Turns agent mode off for one account, whatever its limits are. */
    turnOff(accountId: string): Promise<SavedLimits> {
      return turningOffAtOnce(accountId, () => confirmOff(accountId));
    },

    /** The person has closed the request to check the limits of `accountId`. */
    checked(accountId: string): Promise<void> {
      return oneAtATime(async () => {
        const before = await readMarked();
        const toCheck = before.stored.toCheck.filter(id => id !== accountId);
        const after = await store({ ...before.stored, toCheck }, before);
        if (after.stored.toCheck.join() !== toCheck.join()) {
          throw new Error('the limits read back differ');
        }
      });
    },
  };
}

export type AgentLimitsStore = ReturnType<typeof createAgentLimits>;
