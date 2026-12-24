/**
 * The agent policy of one account, read in the service worker from the stored
 * redux root (`persist:root`, `agentPolicy.policies[<accountId>]`, the object
 * form redux-persist stores). The popup's wizard writes it; the background's
 * agent calls read it per call, for the caps and the signer.
 *
 * `readStoredAgentPolicy` says what is read and what counts as damaged. A
 * damaged entry answers null, which the mode resolver reads as agent mode off
 * and the signer as no policy, so it never signs.
 */
import type { AgentPolicy } from 'ordpool-sdk/core';

import { type NetworkConfiguration, bitcoinNetworkToNetworkMode } from '@leather.io/models';

import { LIMITS_UNREADABLE, readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';

import type { ExpectedAccount } from './background-signer';
import { decodeWalletProbeState } from './decode-wallet-probe-state';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * What the stored root holds as the account's policy, just as it is there: its
 * entry, or an agent-policy slice (or its `policies`) that is there but not of its
 * shape, which might hide one. `undefined` when there is none.
 */
export function storedPolicyEntry(root: unknown, accountId: string): unknown {
  if (!isRecord(root) || root.agentPolicy === undefined) return undefined;
  if (!isRecord(root.agentPolicy)) return root.agentPolicy;
  const policies = root.agentPolicy.policies;
  if (policies === undefined || !isRecord(policies)) return policies;
  return Object.hasOwn(policies, accountId) ? policies[accountId] : undefined;
}

/** Whether the stored root may hold a policy for the account, readable or not. */
function hasStoredPolicy(root: unknown, accountId: string): boolean {
  return storedPolicyEntry(root, accountId) !== undefined;
}

export function decodeAgentPolicy(root: unknown, accountId: string): AgentPolicy | null {
  if (!isRecord(root) || !isRecord(root.agentPolicy)) return null;
  const policies = root.agentPolicy.policies;
  // Own keys only: an id such as `constructor` must not reach the prototype.
  if (!isRecord(policies) || !Object.hasOwn(policies, accountId)) return null;
  return readStoredAgentPolicy(policies[accountId]);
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
      if (hasStoredPolicy(fresh, accountId)) throw new Error(LIMITS_UNREADABLE);
      return undefined;
    },
  };
}
