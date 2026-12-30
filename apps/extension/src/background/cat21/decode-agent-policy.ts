/**
 * The account an agent call or a manual booking acts for: the active one of the stored
 * redux root (`persist:root`), with its limits as they count now (`agent-limits.ts`),
 * read per call, for the caps and the signer.
 */
import type { AgentPolicy } from 'ordpool-sdk/core';

import { type NetworkConfiguration, bitcoinNetworkToNetworkMode } from '@leather.io/models';

import type { AccountLimits } from '@shared/cat21/agent-limits';
import { LIMITS_UNREADABLE } from '@shared/cat21/stored-agent-policy';
import { logger } from '@shared/logger';

import { type ExpectedAccount, SignerError } from './background-signer';
import { decodeWalletProbeState } from './decode-wallet-probe-state';
import { isRootUnreadable } from './stored-root';

interface StoredAccount {
  expected: ExpectedAccount;
  /** The active network configuration, for the bitcoin API the call broadcasts to. */
  networkConfiguration: NetworkConfiguration;
}

/** The account and network a stored redux root names; null without an active or known one. */
export function storedAccount(root: unknown): StoredAccount | null {
  const { accountId, bitcoinNetwork, networkConfiguration } = decodeWalletProbeState(root);
  if (accountId === '' || bitcoinNetwork === null) return null;
  const network = bitcoinNetworkToNetworkMode(bitcoinNetwork);
  return { expected: { accountId, network }, networkConfiguration };
}

/**
 * The account and network the stored wallet state names (`expected`, what the
 * signer pins key access to), its policy as it counts now (`policy`, null when
 * absent or damaged; `policyDamaged` tells the two apart), and a reader that
 * reads that policy again fresh for the signer's later reads: `undefined` when
 * absent, and a throw when it cannot be read, so a damaged policy never reads as
 * "no policy, no caps". Each of those reads also finds the wallet on the same
 * account and network as the first one, or fails with `account-changed`: what was
 * checked for one is neither booked nor signed on another. A state that cannot be
 * understood by then says nothing about the account: `storage-failed`. Null without an
 * active account or a known network.
 */
export async function storedAgentAccount(
  root: unknown,
  readRoot: () => Promise<unknown>,
  readLimits: (accountId: string) => Promise<AccountLimits>
): Promise<
  | (StoredAccount & {
      policy: AgentPolicy | null;
      policyDamaged: boolean;
      readPolicy(): Promise<AgentPolicy | undefined>;
    })
  | null
> {
  const account = storedAccount(root);
  if (!account) return null;
  const { accountId } = account.expected;

  async function limitsNow(): Promise<AccountLimits> {
    try {
      return await readLimits(accountId);
    } catch (error) {
      // Storage that does not answer says nothing about the limits.
      logger.error('Reading the limits', error);
      return 'unreadable';
    }
  }

  const limits = await limitsNow();
  return {
    ...account,
    policy: typeof limits === 'object' ? limits : null,
    policyDamaged: limits === 'unreadable',
    readPolicy: async () => {
      const now = await readRoot();
      if (isRootUnreadable(now)) throw new SignerError('storage-failed');
      // With the whole configuration: two test networks have the same mode.
      if (JSON.stringify(storedAccount(now)) !== JSON.stringify(account)) {
        throw new SignerError('account-changed');
      }
      const fresh = await limitsNow();
      if (fresh === 'unreadable') throw new Error(LIMITS_UNREADABLE);
      return fresh === 'none' ? undefined : fresh;
    },
  };
}
