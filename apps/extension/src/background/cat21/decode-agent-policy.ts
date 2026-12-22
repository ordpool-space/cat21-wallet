/**
 * The agent policy of one account, read in the service worker from the stored
 * redux root (`persist:root`, `agentPolicy.policies[<accountId>]`, the object
 * form redux-persist stores). The popup's wizard writes it; the background's
 * agent calls read it per call, for the caps and the signer.
 *
 * Strict: a policy is read only when every field has the type and range the
 * SDK's `AgentPolicy` names (sat amounts as non-negative safe integers, the fee
 * rate as a finite non-negative number, the allowlists as string lists of
 * known kinds). Anything else answers null, which the mode resolver reads as
 * agent mode off and the signer as no policy, so a damaged policy never signs.
 * The answer carries the known fields only.
 */
import type { AgentActionKind, AgentPolicy } from 'ordpool-sdk/core';

import { type NetworkConfiguration, bitcoinNetworkToNetworkMode } from '@leather.io/models';

import type { ExpectedAccount } from './background-signer';
import { decodeWalletProbeState } from './decode-wallet-probe-state';

const KINDS: readonly AgentActionKind[] = [
  'cat21_mint',
  'cat21_transfer',
  'cat21_create_ask',
  'cat21_accept_bid',
  'cat21_place_bid',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSats(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isKind(value: unknown): value is AgentActionKind {
  return KINDS.some(kind => kind === value);
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

/**
 * Whether the stored root may hold a policy for the account, readable or not:
 * an entry for it, or an agent-policy slice (or its `policies`) that is there
 * but not of its shape, which might hide one.
 */
export function hasStoredPolicy(root: unknown, accountId: string): boolean {
  if (!isRecord(root) || root.agentPolicy === undefined) return false;
  if (!isRecord(root.agentPolicy)) return true;
  const policies = root.agentPolicy.policies;
  if (policies === undefined) return false;
  if (!isRecord(policies)) return true;
  return Object.hasOwn(policies, accountId);
}

/**
 * Whether the stored root says that the account has no policy: its agent-policy
 * slice and the slice's `policies` are there, with no entry for the account. A
 * root or a slice that is missing or not of its shape says nothing.
 */
export function namesNoPolicy(root: unknown, accountId: string): boolean {
  return (
    isRecord(root) &&
    isRecord(root.agentPolicy) &&
    isRecord(root.agentPolicy.policies) &&
    !Object.hasOwn(root.agentPolicy.policies, accountId)
  );
}

export function decodeAgentPolicy(root: unknown, accountId: string): AgentPolicy | null {
  if (!isRecord(root) || !isRecord(root.agentPolicy)) return null;
  const policies = root.agentPolicy.policies;
  // Own keys only: an id such as `constructor` must not reach the prototype.
  if (!isRecord(policies) || !Object.hasOwn(policies, accountId)) return null;
  const stored = policies[accountId];
  if (!isRecord(stored)) return null;
  const {
    enabled,
    maxSpendPerActionSats,
    dailyCapSats,
    maxFeeRateSatPerVbyte,
    floorPriceSatsPerCat,
    allowedCounterparties,
    allowedOperations,
  } = stored;
  if (
    typeof enabled !== 'boolean' ||
    !isSats(maxSpendPerActionSats) ||
    !isSats(dailyCapSats) ||
    typeof maxFeeRateSatPerVbyte !== 'number' ||
    !Number.isFinite(maxFeeRateSatPerVbyte) ||
    maxFeeRateSatPerVbyte < 0 ||
    !isSats(floorPriceSatsPerCat) ||
    !isStringList(allowedCounterparties)
  ) {
    return null;
  }
  const policy: AgentPolicy = {
    enabled,
    maxSpendPerActionSats,
    dailyCapSats,
    maxFeeRateSatPerVbyte,
    floorPriceSatsPerCat,
    allowedCounterparties: [...allowedCounterparties],
  };
  if (allowedOperations === undefined) return policy;
  if (!Array.isArray(allowedOperations) || !allowedOperations.every(isKind)) return null;
  return { ...policy, allowedOperations: [...allowedOperations] };
}

/**
 * The account and network the stored wallet state names (`expected`, what the
 * signer pins key access to), its policy as stored now (`policy`, null when
 * absent or damaged; `policyDamaged` tells the two apart), and a reader that
 * reads that policy again fresh from storage for the signer's later reads:
 * `undefined` when absent, and a throw when stored but damaged, so a damaged
 * policy never reads as "no policy, no caps". Null without an active account
 * or a known network.
 */
export function storedAgentAccount(
  root: unknown,
  readRoot: () => Promise<unknown>
): {
  expected: ExpectedAccount;
  /** The active network configuration, for the bitcoin API the call broadcasts to. */
  networkConfiguration: NetworkConfiguration;
  policy: AgentPolicy | null;
  policyDamaged: boolean;
  readPolicy(): Promise<AgentPolicy | undefined>;
} | null {
  const state = decodeWalletProbeState(root);
  if (state.accountId === '' || state.bitcoinNetwork === null) return null;
  const accountId = state.accountId;
  return {
    expected: { accountId, network: bitcoinNetworkToNetworkMode(state.bitcoinNetwork) },
    networkConfiguration: state.networkConfiguration,
    policy: decodeAgentPolicy(root, accountId),
    policyDamaged: hasStoredPolicy(root, accountId) && decodeAgentPolicy(root, accountId) === null,
    readPolicy: async () => {
      const fresh = await readRoot();
      const policy = decodeAgentPolicy(fresh, accountId);
      if (policy) return policy;
      if (hasStoredPolicy(fresh, accountId)) throw new Error('policy-unreadable');
      return undefined;
    },
  };
}
