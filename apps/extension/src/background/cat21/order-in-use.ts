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

/** The number of accounts the wallet shows for a software wallet: the first one always. */
function accountCountOf(root: unknown, fingerprint: string): number {
  const chains = isRecord(root) && isRecord(root.chains) ? root.chains : {};
  const chain = isRecord(chains.stx) ? chains.stx[fingerprint] : undefined;
  return isRecord(chain) && typeof chain.highestAccountIndex === 'number'
    ? chain.highestAccountIndex + 1
    : 1;
}

/** Whether a Ledger wallet keeps a key of the account: `[<fingerprint>/84'/0'/<index>']<xpub>`. */
function hasLedgerKey(root: unknown, fingerprint: string, index: number): boolean {
  if (!isRecord(root) || !isRecord(root.keychains) || !isRecord(root.keychains.entities)) {
    return false;
  }
  return Object.values(root.keychains.entities).some(keychain => {
    if (!isRecord(keychain) || typeof keychain.descriptor !== 'string') return false;
    const [origin] = keychain.descriptor.replace(/^\[/u, '').split(']');
    const [owner, , , account] = origin.split('/');
    return owner === fingerprint && account === `${index}'`;
  });
}

function hasAccount(root: unknown, wallets: Record<string, unknown>[], accountId: string) {
  const [fingerprint, position] = accountId.split(':');
  const index = Number(position);
  return wallets.some(wallet => {
    if (wallet.fingerprint !== fingerprint) return false;
    return wallet.type === 'ledger'
      ? hasLedgerKey(root, fingerprint, index)
      : index < accountCountOf(root, fingerprint);
  });
}

/**
 * Refuses an order the wallet as it is now does not stand behind: it is locked
 * or was in between, the account the order was signed with is gone, or another network is set. A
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
  if (!hasAccount(root, wallets, accountId)) {
    throw new SendRefusedError('account-changed');
  }
  const { bitcoinNetwork, networkConfiguration } = decodeWalletProbeState(root);
  const isSet = bitcoinNetwork !== null && networkConfiguration.id === networkId;
  if (!isSet && !isNetworkNamedBySite) throw new SendRefusedError('network-changed');
}
