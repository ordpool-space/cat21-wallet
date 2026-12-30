import type { AccountId } from '@leather.io/models';

import { assumedZeroFingerprint } from '@shared/utils';

/**
 * The account the wallet is on by its state: the first one of the wallet without a known
 * fingerprint while none is set. The pages and the check before a signature both ask here.
 */
export function accountInUse(active: AccountId | null): AccountId {
  return active ?? { fingerprint: assumedZeroFingerprint, accountIndex: 0 };
}

/** The account and the network something was made for. */
export interface MadeFor {
  /** `<fingerprint of the key>:<accountIndex>` */
  accountId: string;
  networkId: string;
}

/** What a transaction is signed for, and what of it a request named. */
export interface SignedFor extends MadeFor {
  /** Whether a site's request opened the window for that account, whichever is the active one. */
  isAccountNamedByRequest: boolean;
  /** Whether a site's request named that network, whatever the wallet is set to. */
  isNetworkNamedBySite: boolean;
}

export type OwnerChange = 'account-changed' | 'network-changed';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * What changed since a page's state was made, null while it is still for `now`. A state that
 * does not say what it was made for counts as made for another account.
 */
export function ownerChange(madeFor: unknown, now: MadeFor): OwnerChange | null {
  if (!isRecord(madeFor) || madeFor.accountId !== now.accountId) return 'account-changed';
  return madeFor.networkId === now.networkId ? null : 'network-changed';
}
