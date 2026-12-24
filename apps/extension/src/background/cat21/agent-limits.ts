/**
 * The spending limits of the accounts, in their own key (`AGENT_LIMITS_KEY`) with the
 * service worker as the only writer: one instance, created by the background (pinned
 * by the architecture spec). The pages ask it over `CAT21_LIMITS_PORT`.
 *
 * Saving: write, read back, and only then say `stored`; any other answer says only
 * what was read. A save compares the stored limits with those its form was opened
 * with; when they are neither those nor the new ones, nothing is stored and the answer
 * carries them. Turning agent
 * mode off never waits for that: off is stored onto whatever is there, and
 * `AGENT_MODE_OFF_KEY` holds it while the browser is open, also when the limits cannot
 * be stored. `turnOff` writes off beside the limits (`agentModeOffKey`), at once and
 * without a read, so it works while they cannot be read and leaves them as they are.
 *
 * A save shares its order with the spend ledger's bookings (`oneAtATime`), so the
 * limits a booking is checked against hold until it is booked. A read takes no turn:
 * the ledger's own step reads.
 *
 * Moving in: while `AGENT_LIMITS_MOVED_KEY` is absent, the first read or save takes
 * the limits from the redux root, once, with agent mode off for every account until
 * its limits are saved, and asks each person to check them (`toCheck`). Limits and
 * mark are one write. With the mark set the root is never read for limits, and limits
 * that are gone or of another shape read as `unreadable`: agent mode is off and
 * nothing is signed until the person saves them.
 *
 * Removing the wallet empties the limits and sets a new mark. A write that meets
 * another mark than the one it read empties them again.
 */
import type { AgentPolicy } from 'ordpool-sdk/core';

import {
  type AccountLimits,
  type AgentLimits,
  type LimitsNotSaved,
  type SavedLimits,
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
interface MarkedLimits {
  stored: StoredLimits;
  /** The accounts with `agentModeOffKey` set. */
  off: string[];
  mark: unknown;
}

interface StoredLimits {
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

function toStored(value: unknown): StoredLimits {
  if (!isRecord(value) || !isRecord(value.accounts) || !isStringList(value.toCheck)) {
    return { accounts: {}, toCheck: [], othersUnreadable: true };
  }
  return {
    accounts: value.accounts,
    toCheck: value.toCheck,
    othersUnreadable: value.othersUnreadable === true,
  };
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

export function createAgentLimits(deps: AgentLimitsDeps) {
  const { local, session, oneAtATime } = deps;
  let moving: Promise<void> | null = null;
  /** One entry for every turning off that is under way. */
  const turningOff: string[] = [];

  async function moveIn(): Promise<void> {
    const limits = fromRoot(await readKey(local, ROOT_KEY), await deps.accountsWithSpend());
    // Removing the wallet sets the mark too, perhaps since the first look.
    if ((await readKey(local, AGENT_LIMITS_MOVED_KEY)) !== undefined) return;
    await write(local, { ...noAgentLimits(), [AGENT_LIMITS_KEY]: limits });
    if ((await readKey(local, AGENT_LIMITS_MOVED_KEY)) === undefined) {
      throw new Error('the limits are not stored');
    }
  }

  /** Both in one read, so they belong together. */
  async function readMarked(): Promise<MarkedLimits> {
    const keys = [AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY];
    let items = await readKeys(local, keys);
    if (items[AGENT_LIMITS_MOVED_KEY] === undefined) {
      // Reads that come together move in once.
      moving ??= moveIn().finally(() => {
        moving = null;
      });
      await moving;
      items = await readKeys(local, keys);
    }
    const stored = toStored(items[AGENT_LIMITS_KEY]);
    const accountIds = Object.keys(stored.accounts);
    const offKeys = await readKeys(local, accountIds.map(agentModeOffKey));
    return {
      stored,
      // Anything but a clear no counts as off.
      off: accountIds.filter(id => (offKeys[agentModeOffKey(id)] ?? false) !== false),
      mark: items[AGENT_LIMITS_MOVED_KEY],
    };
  }

  /** Stores `next` in place of what was read with `mark`, and answers what is there then. */
  async function store(next: StoredLimits, mark: unknown): Promise<MarkedLimits> {
    await write(local, { [AGENT_LIMITS_KEY]: next });
    const after = await readMarked();
    if (after.mark === mark) return after;
    await write(local, noAgentLimits());
    throw new Error('the wallet was removed meanwhile');
  }

  /** The accounts agent mode is off for until the browser closes; another shape means all. */
  async function readOff(): Promise<(accountId: string) => boolean> {
    const off = await readKey(session, AGENT_MODE_OFF_KEY);
    if (off === undefined) return () => false;
    return accountId => !isStringList(off) || off.includes(accountId);
  }

  async function holdOff(accountId: string, isOff: boolean): Promise<void> {
    const off = await readKey(session, AGENT_MODE_OFF_KEY);
    const others = isStringList(off) ? off.filter(id => id !== accountId) : [];
    await write(session, { [AGENT_MODE_OFF_KEY]: isOff ? [...others, accountId] : others });
    if ((await readOff())(accountId) !== isOff) throw new Error('agent mode off is not held');
  }

  async function readAll(): Promise<AgentLimits> {
    const [marked, isHeldOff] = await Promise.all([readMarked(), readOff()]);
    return asTheyCount(marked, id => isHeldOff(id) || turningOff.includes(id));
  }

  /**
   * Stores `limits` for one account and reads them back. Only then does agent mode
   * turned off beside them end: until that is read back too, it is off.
   */
  async function storeFor(
    accountId: string,
    limits: AgentPolicy,
    { stored, mark }: MarkedLimits
  ): Promise<void> {
    const after = await store(
      {
        ...stored,
        accounts: { ...stored.accounts, [accountId]: limits },
        toCheck: stored.toCheck.filter(id => id !== accountId),
      },
      mark
    );
    if (!isSameLimits(storedFor({ ...after, off: [] }, accountId), limits)) {
      throw new Error('the limits read back differ');
    }
    if (!after.off.includes(accountId) || turningOff.includes(accountId)) return;
    await write(local, { [agentModeOffKey(accountId)]: false });
    const { off } = await readMarked();
    if (off.includes(accountId) && !turningOff.includes(accountId)) {
      throw new Error('agent mode is still off');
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

  /** What applies now that a change is not stored, read from storage. */
  async function whatApplies(
    accountId: string,
    asked: { isOn: boolean; isTurningOff: boolean; isHeldOff: boolean }
  ): Promise<LimitsNotSaved> {
    let now: AccountLimits;
    try {
      now = storedFor(await readMarked(), accountId);
    } catch (error) {
      logger.error('Reading the limits', error);
      if (asked.isHeldOff) return 'agent-mode-off-for-now';
      return asked.isTurningOff ? 'agent-mode-not-checked' : 'limits-not-checked';
    }
    if (typeof now === 'string' || !now.enabled) return 'agent-mode-stays-off';
    if (asked.isHeldOff) return 'agent-mode-off-for-now';
    return asked.isOn ? 'old-limits-apply' : 'agent-mode-still-on';
  }

  async function save(
    accountId: string,
    limits: AgentPolicy,
    openedWith: AccountLimits
  ): Promise<SavedLimits> {
    const isTurningOff = !limits.enabled && typeof openedWith === 'object' && openedWith.enabled;
    let isHeldOff = false;
    try {
      const wasOff = await readOff();
      isHeldOff = wasOff(accountId);
      if (!limits.enabled) isHeldOff = (await tryToHoldOff(accountId)) || isHeldOff;
      const before = await readMarked();
      const shown = limitsOf(asTheyCount(before, wasOff), accountId);
      const isChanged = !isSameLimits(shown, openedWith) && !isSameLimits(shown, limits);
      if (isChanged && limits.enabled) return { outcome: 'changed', stored: shown };
      const next = isChanged && typeof shown === 'object' ? { ...shown, enabled: false } : limits;
      await storeFor(accountId, next, before);
      // The stored limits say it now.
      if (isHeldOff) await holdOff(accountId, false);
      if (next.enabled && turningOff.includes(accountId)) {
        return { outcome: 'changed', stored: { ...next, enabled: false } };
      }
      if (isSameLimits(next, limits)) return { outcome: 'stored' };
      return { outcome: 'changed', stored: next };
    } catch (error) {
      logger.error('Saving the limits', error);
      const asked = { isOn: limits.enabled, isTurningOff, isHeldOff };
      return { outcome: await whatApplies(accountId, asked) };
    }
  }

  function writeOff(accountId: string): Promise<void> {
    return write(local, { [agentModeOffKey(accountId)]: true });
  }

  /** Off once more, now that no save is under way that could end it, and read back. */
  async function confirmOff(accountId: string): Promise<SavedLimits> {
    try {
      await writeOff(accountId);
      if ((await readKey(local, agentModeOffKey(accountId))) !== true) {
        throw new Error('agent mode off is not stored');
      }
      return { outcome: 'stored' };
    } catch (error) {
      logger.error('Turning agent mode off', error);
      const isHeldOff = await tryToHoldOff(accountId);
      const asked = { isOn: false, isTurningOff: true, isHeldOff };
      return { outcome: await whatApplies(accountId, asked) };
    }
  }

  return {
    /** The limits of every account as they count now. Fails when storage does not answer. */
    read: readAll,

    /** The limits of one account, for an agent call and for a booking. */
    async readFor(accountId: string): Promise<AccountLimits> {
      return limitsOf(await readAll(), accountId);
    },

    /** Saves the limits of one account; `openedWith` are those its form was opened with. */
    save(accountId: string, limits: AgentPolicy, openedWith: AccountLimits): Promise<SavedLimits> {
      return oneAtATime(() => save(accountId, limits, openedWith));
    },

    /** Turns agent mode off for one account, whatever its limits are. */
    async turnOff(accountId: string): Promise<SavedLimits> {
      // From the first moment on, whatever else is under way: no save ends it and no
      // booking goes by limits with agent mode on. `confirmOff` says what came of it.
      turningOff.push(accountId);
      try {
        await writeOff(accountId).catch((error: unknown) =>
          logger.error('Turning agent mode off', error)
        );
        return await oneAtATime(() => confirmOff(accountId));
      } finally {
        turningOff.splice(turningOff.indexOf(accountId), 1);
      }
    },

    /** The person has closed the request to check the limits of `accountId`. */
    checked(accountId: string): Promise<void> {
      return oneAtATime(async () => {
        const { stored, mark } = await readMarked();
        const toCheck = stored.toCheck.filter(id => id !== accountId);
        await store({ ...stored, toCheck }, mark);
      });
    },
  };
}

export type AgentLimitsStore = ReturnType<typeof createAgentLimits>;
