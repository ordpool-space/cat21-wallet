import type { Store } from '@reduxjs/toolkit';
import type { AgentPolicy } from 'ordpool-sdk/core';

import { readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';
import { logger } from '@shared/logger';
import { getRootState } from '@shared/storage/get-root-state';
import { within } from '@shared/storage/within';

import { type RootState, persistor } from '@app/store';
import { decodeAgentPolicy, storedPolicyEntry } from '@background/cat21/decode-agent-policy';

import { takeOverStoredPolicy } from './agent-policy.slice';
import {
  type KnownLimits,
  agentModeTurnedOff,
  agentModeTurnedOn,
  limitsNotStored,
  limitsStored,
} from './limits-not-stored.slice';

/** How long the write, and the read after it, may take each. */
const STORAGE_LIMIT_MS = 5_000;

/** The number of the latest save or look this page has begun for each account. */
const latestTurn = new Map<string, number>();

/**
 * Begins a save of the account's limits, or a look at them, and gives its number.
 * Only the latest one goes on after a wait: any earlier one sets and writes nothing
 * more (`isLatestTurn`).
 */
export function beginTurn(accountId: string): number {
  const turn = (latestTurn.get(accountId) ?? 0) + 1;
  latestTurn.set(accountId, turn);
  return turn;
}

export function isLatestTurn(accountId: string, turn: number): boolean {
  return latestTurn.get(accountId) === turn;
}

type LimitsStore = Pick<Store<RootState>, 'dispatch' | 'getState'>;

/** `stored`, or what applies now, as far as storage says it. */
export type StoredOrApplying =
  | 'stored'
  | 'old-limits-apply'
  | 'agent-mode-stays-off'
  | 'agent-mode-still-on'
  | 'limits-not-checked'
  | 'agent-mode-not-checked';

/** What a read found: how it counts (`known`), and just as it is there (`entry`). */
async function readLimits(accountId: string): Promise<{ known: KnownLimits; entry?: unknown }> {
  try {
    const root = await within(STORAGE_LIMIT_MS, 'reading the limits', getRootState());
    const entry = storedPolicyEntry(root, accountId);
    if (entry === undefined) return { known: 'none' };
    return { known: decodeAgentPolicy(root, accountId) ?? 'unreadable', entry };
  } catch (error) {
    logger.error('Reading the limits back', error);
    return { known: 'not-read' };
  }
}

/** By value and in the form a read gives them: storage has an order of its own. */
export function isSameLimits(known: KnownLimits, limits: AgentPolicy | undefined): boolean {
  return JSON.stringify(known) === JSON.stringify(readStoredAgentPolicy(limits));
}

/**
 * What storage holds for the account now, read the way the service worker reads it
 * for an agent, and whether that is what the page has set (`isStored`). When it is
 * not, the page goes by it from here on and keeps it (`keepWhatApplies`). An answer
 * that comes after a later turn of the account has begun changes nothing: that turn
 * has a check of its own.
 */
export async function checkLimits(
  store: LimitsStore,
  accountId: string,
  turn: number
): Promise<{ known: KnownLimits; isStored: boolean }> {
  const { known, entry } = await readLimits(accountId);
  if (!isLatestTurn(accountId, turn)) return { known, isStored: false };
  const wanted = store.getState().agentPolicy.policies[accountId];
  const isStored = isSameLimits(known, wanted);
  if (isStored) {
    store.dispatch(limitsStored({ accountId }));
    if (wanted.enabled) store.dispatch(agentModeTurnedOn({ accountId }));
    // The page has an entry for the account only while its wallet is there.
  } else if (wanted) {
    store.dispatch(limitsNotStored({ accountId, known }));
    keepWhatApplies(store, accountId, { wanted, known, entry });
  }
  return { known, isStored };
}

/**
 * After limits that are not stored: the page takes over what was read as this
 * account's own, so that the next change of the page stores nothing else. Once agent
 * mode was turned off it takes nothing over and keeps it off. A read without an
 * answer gives nothing to take over.
 */
function keepWhatApplies(
  store: LimitsStore,
  accountId: string,
  { wanted, known, entry }: { wanted: AgentPolicy; known: KnownLimits; entry?: unknown }
) {
  const turnedOff = store.getState().agentModeTurnedOff[accountId];
  if (turnedOff) {
    if (wanted.enabled) store.dispatch(takeOverStoredPolicy({ accountId, entry: turnedOff }));
    return;
  }
  if (known === 'not-read') return;
  if (typeof known === 'object' && known.enabled && !wanted.enabled) {
    store.dispatch(agentModeTurnedOff({ accountId, policy: wanted }));
    return;
  }
  store.dispatch(takeOverStoredPolicy({ accountId, entry }));
}

/** `checkLimits` once a write that is under way has ended, or after its time is up. */
export async function checkWrittenLimits(store: LimitsStore, accountId: string, turn: number) {
  try {
    await within(STORAGE_LIMIT_MS, 'saving the limits', persistor.flush());
  } catch (error) {
    logger.error('Saving the limits', error);
  }
  return checkLimits(store, accountId, turn);
}

/**
 * Ends once the limits just set for the account are stored. redux-persist keeps a
 * failed write to itself, so the stored root says whether they are there
 * (`checkLimits`). When they are not, the answer says what applies.
 */
export async function confirmLimits(
  store: LimitsStore,
  accountId: string,
  { limits, isTurningOff, turn }: { limits: AgentPolicy; isTurningOff: boolean; turn: number }
): Promise<StoredOrApplying> {
  const { known } = await checkWrittenLimits(store, accountId, turn);
  if (isSameLimits(known, limits)) return 'stored';
  if (known === 'not-read') return isTurningOff ? 'agent-mode-not-checked' : 'limits-not-checked';
  if (typeof known === 'string' || !known.enabled) return 'agent-mode-stays-off';
  const isKeptOff = Object.hasOwn(store.getState().agentModeTurnedOff, accountId);
  return isKeptOff ? 'agent-mode-still-on' : 'old-limits-apply';
}
