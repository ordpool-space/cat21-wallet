import { type OwnerChange, type SignedFor, accountInUse } from '@shared/cat21/signed-for';

import { decodeWalletProbeState } from './decode-wallet-probe-state';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** `<fingerprint>:<accountIndex>`, and an empty one, which is nobody's, for a damaged account. */
function accountIdIn(root: unknown) {
  const isNoneSet = isRecord(root) && isRecord(root.active) && root.active.account === null;
  if (!isNoneSet) return decodeWalletProbeState(root).accountId;
  const { fingerprint, accountIndex } = accountInUse(null);
  return `${fingerprint}:${accountIndex}`;
}

/**
 * What the stored state (`persist:root`) is set to by now besides what a transaction is
 * signed for: another account, by the fingerprint of its key and its index, or another
 * network. Null for neither, and for the part a site's request named itself.
 */
export function changeInRoot(
  root: unknown,
  { accountId, isAccountNamedByRequest, networkId, isNetworkNamedBySite }: SignedFor
): OwnerChange | null {
  const active = decodeWalletProbeState(root);
  if (accountIdIn(root) !== accountId && !isAccountNamedByRequest) return 'account-changed';
  const isSet = active.bitcoinNetwork !== null && active.networkConfiguration.id === networkId;
  return isSet || isNetworkNamedBySite ? null : 'network-changed';
}
