import type { SendOrder } from '@shared/cat21/send-order';
import { SendRefusedError } from '@shared/cat21/send-refusals';

import { decodeWalletProbeState } from './decode-wallet-probe-state';

interface OrderInUseDeps {
  /** The id of the unlock the wallet is in; null while it is locked. */
  readUnlockId(): Promise<string | null>;
  /** The stored redux root (`persist:root`). */
  readRoot(): Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function walletsIn(root: unknown): Record<string, unknown>[] {
  if (!isRecord(root) || !isRecord(root.wallets) || !isRecord(root.wallets.entities)) return [];
  return Object.values(root.wallets.entities).filter(isRecord);
}

/**
 * Refuses an order the wallet as it is now does not stand behind: it is locked
 * or was in between, the wallet the order was signed with is gone, or another network is set. A
 * site's request may name a network of its own, which counts instead of the one
 * that is set. Wallets on a Ledger alone have no session key and are never
 * locked. Which account is the active one is not asked: a window may show another.
 */
export async function assertOrderInUse(
  { accountId, unlockId, networkId, isNetworkNamedBySite }: SendOrder,
  { readUnlockId, readRoot }: OrderInUseDeps
): Promise<void> {
  let root: unknown;
  let current: string | null;
  try {
    root = await readRoot();
    current = await readUnlockId();
  } catch (cause) {
    throw new SendRefusedError('storage-failed', { cause });
  }
  const wallets = walletsIn(root);
  const isLedgerOnly = wallets.length > 0 && wallets.every(({ type }) => type === 'ledger');
  const isSameUnlock = current !== null && unlockId === current;
  if (!isSameUnlock && !isLedgerOnly) throw new SendRefusedError('locked');
  const [fingerprint] = accountId.split(':');
  if (!wallets.some(wallet => wallet.fingerprint === fingerprint)) {
    throw new SendRefusedError('account-changed');
  }
  const { bitcoinNetwork, networkConfiguration } = decodeWalletProbeState(root);
  const isSet = bitcoinNetwork !== null && networkConfiguration.id === networkId;
  if (!isSet && !isNetworkNamedBySite) throw new SendRefusedError('network-changed');
}
