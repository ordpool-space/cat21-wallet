/**
 * The spending limits of the accounts as they count now, in the form the service
 * worker (`background/cat21/agent-limits.ts`) reads them for an agent and hands them
 * to the wallet's own pages.
 */
import type { AgentPolicy } from 'ordpool-sdk/core';

import { readStoredAgentPolicy } from './stored-agent-policy';

/** One account's limits. `none`: never saved. `unreadable`: there, but not to be read. */
export type AccountLimits = AgentPolicy | 'none' | 'unreadable';

export interface AgentLimits {
  accounts: Record<string, AgentPolicy | 'unreadable'>;
  /** What an account without an entry has. */
  others: 'none' | 'unreadable';
  /** The accounts whose person is asked to check the limits. */
  toCheck: string[];
}

/**
 * What a save came to: `stored`; the limits stored since the form was opened; or
 * what applies now, as far as storage says it.
 */
export type SavedLimits =
  | { outcome: 'stored' }
  | { outcome: 'changed'; stored: AccountLimits }
  | { outcome: LimitsNotSaved };

export type LimitsNotSaved =
  | 'old-limits-apply'
  | 'agent-mode-stays-off'
  | 'saved-agent-mode-stays-off'
  | 'saved-agent-mode-off-for-now'
  | 'agent-mode-off-for-now'
  | 'agent-mode-off-may-not-last'
  | 'limits-not-checked'
  | 'agent-mode-not-checked';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

export function limitsOf(limits: AgentLimits, accountId: string): AccountLimits {
  // Own keys only: an id such as `constructor` must not reach the prototype.
  return Object.hasOwn(limits.accounts, accountId) ? limits.accounts[accountId] : limits.others;
}

/** Whether agent mode is on. Limits that are not there, or cannot be read, are off. */
export function isAgentModeOn(limits: AccountLimits): boolean {
  return readStoredAgentPolicy(limits)?.enabled === true;
}

/** Whether both say the same, field by field in one order: storage has an order of its own. */
export function isSameLimits(a: AccountLimits, b: AccountLimits): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  return JSON.stringify(readStoredAgentPolicy(a)) === JSON.stringify(readStoredAgentPolicy(b));
}

/** `value` as an account's limits, or null when it is none of the three. */
export function asAccountLimits(value: unknown): AccountLimits | null {
  return value === 'none' || value === 'unreadable' ? value : readStoredAgentPolicy(value);
}

/** The limits as the service worker sent them, or null for any other shape. */
export function asAgentLimits(value: unknown): AgentLimits | null {
  if (!isRecord(value) || !isRecord(value.accounts) || !isStringList(value.toCheck)) return null;
  if (value.others !== 'none' && value.others !== 'unreadable') return null;
  const accounts: AgentLimits['accounts'] = {};
  for (const [accountId, entry] of Object.entries(value.accounts)) {
    accounts[accountId] = readStoredAgentPolicy(entry) ?? 'unreadable';
  }
  return { accounts, others: value.others, toCheck: value.toCheck };
}
