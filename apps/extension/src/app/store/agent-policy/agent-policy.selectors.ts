import type { AgentPolicy } from 'ordpool-sdk/core';

import { readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';

import type { RootState } from '@app/store';

/**
 * Selectors for the per-account agent-policy state. Each selector takes
 * the accountId it cares about; we don't bake "active account"
 * resolution into the selector itself because the dispatcher (background-
 * side) doesn't go through the React `useActiveAccount` hook chain.
 *
 * @knipignore -- HACK Cat21: consumed by agent-policy-deps.ts and
 *   future wizard UI; both are themselves @knipignore-tagged so knip
 *   can't trace the chain on its own.
 */

/**
 * Return the AgentPolicy for an account as stored (`readStoredAgentPolicy`
 * says how it counts), or `undefined` if the account
 * has never had a policy set (or it was cleared). For limits that are not known
 * to be stored it is what storage holds (`limitsNotStoredSlice`), `'unreadable'`
 * when that cannot be told. A missing policy is
 * the explicit signal that agent mode is OFF for that account; the
 * dispatcher reads `undefined` and refuses any autonomous action.
 */
export function selectAgentPolicyForAccount(
  state: RootState,
  accountId: string
): AgentPolicy | 'unreadable' | undefined {
  if (!Object.hasOwn(state.limitsNotStored, accountId))
    return state.agentPolicy.policies[accountId];
  const known = state.limitsNotStored[accountId];
  if (known === 'none') return undefined;
  return known === 'not-read' ? 'unreadable' : known;
}

/**
 * Convenience for first-run wizard / settings UI: `true` iff the account
 * has a stored policy that is readable, says `enabled: true` and allows at
 * least one action (`readStoredAgentPolicy`). UI code reads
 * this to decide whether to show "Agent mode is ON" vs "Set up agent
 * mode" affordances.
 */
export function selectIsAgentModeEnabledForAccount(state: RootState, accountId: string): boolean {
  return readStoredAgentPolicy(selectAgentPolicyForAccount(state, accountId))?.enabled === true;
}
