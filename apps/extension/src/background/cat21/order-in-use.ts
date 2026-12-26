import {
  makeNativeSegwitAccountDerivationPath,
  makeTaprootAccountDerivationPath,
} from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';

import type { SendOrder } from '@shared/cat21/send-order';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import type { MadeFor, SignedFor } from '@shared/cat21/signed-for';

import { changeInRoot } from './change-in-root';
import { storedNetworkOf } from './decode-wallet-probe-state';
import { isRootUnreadable } from './stored-root';

interface OrderInUseDeps {
  /** The id of the unlock the wallet is in; null while it is locked. */
  readUnlockId(): Promise<string | null>;
  /** The name of the stored wallet; null without one. */
  readWalletId(): Promise<string | null>;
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

/** Wallets on a Ledger alone have no session key and are never locked. */
export function isOnLedgerAlone(root: unknown): boolean {
  const wallets = walletsIn(root);
  return wallets.length > 0 && wallets.every(({ type }) => type === 'ledger');
}

/** Whether the wallet of an account (`<fingerprint>:<accountIndex>`) is stored. */
export function hasWalletOf(root: unknown, accountId: string): boolean {
  const [fingerprint] = accountId.split(':');
  return walletsIn(root).some(wallet => wallet.fingerprint === fingerprint);
}

/** The number of accounts the wallet shows for a software wallet: the first one always. */
function accountCountOf(root: unknown, fingerprint: string): number {
  const chains = isRecord(root) && isRecord(root.chains) ? root.chains : {};
  const chain = isRecord(chains.stx) ? chains.stx[fingerprint] : undefined;
  return isRecord(chain) && typeof chain.highestAccountIndex === 'number'
    ? chain.highestAccountIndex + 1
    : 1;
}

/**
 * Whether a Ledger wallet keeps a bitcoin key of the account, for its payment or its
 * ordinals address: `[<path with the fingerprint in place of m>]<xpub>`. The paths are
 * those the wallet derives its keys with, coin type included (`coinTypeMap`).
 */
function hasLedgerKey(
  root: unknown,
  { fingerprint, index, mode }: { fingerprint: string; index: number; mode: BitcoinNetworkModes }
): boolean {
  if (!isRecord(root) || !isRecord(root.keychains) || !isRecord(root.keychains.entities)) {
    return false;
  }
  const origins = [
    makeNativeSegwitAccountDerivationPath(mode, index),
    makeTaprootAccountDerivationPath(mode, index),
  ].map(path => `[${path.replace('m', fingerprint)}]`);
  return Object.values(root.keychains.entities).some(keychain => {
    const descriptor = isRecord(keychain) ? keychain.descriptor : null;
    return typeof descriptor === 'string' && origins.some(origin => descriptor.startsWith(origin));
  });
}

function hasAccount(root: unknown, accountId: string, mode: BitcoinNetworkModes): boolean {
  const [fingerprint, position] = accountId.split(':');
  const index = Number(position);
  return walletsIn(root).some(wallet => {
    if (wallet.fingerprint !== fingerprint) return false;
    return wallet.type === 'ledger'
      ? hasLedgerKey(root, { fingerprint, index, mode })
      : index < accountCountOf(root, fingerprint);
  });
}

/** Whether the wallet has the account, on a network it knows. */
export function isAccountInRoot(root: unknown, { accountId, networkId }: MadeFor): boolean {
  const mode = storedNetworkOf(root, networkId)?.chain.bitcoin.mode;
  return mode !== undefined && hasAccount(root, accountId, mode);
}

/**
 * Refuses an order the wallet as it is now does not stand behind: another wallet is
 * stored than the one it was signed for, it is locked or was in between, the account the
 * order was signed with is gone, or another account or network is set. A site's request may
 * name an account and a network of its own, which count instead of those that are set.
 */
export async function assertOrderInUse(
  order: SignedFor & Pick<SendOrder, 'unlockId' | 'walletId'>,
  { readUnlockId, readWalletId, readRoot }: OrderInUseDeps
): Promise<void> {
  const { accountId, unlockId, walletId, networkId } = order;
  let root: unknown;
  let current: string | null;
  let storedId: string | null;
  try {
    // The id comes last: when it is the one of the order, the root before it was of that wallet.
    root = await readRoot();
    current = await readUnlockId();
    storedId = await readWalletId();
  } catch (cause) {
    throw new SendRefusedError('storage-failed', { cause });
  }
  if (walletId === null || walletId !== storedId) throw new SendRefusedError('wallet-changed');
  if (isRootUnreadable(root)) throw new SendRefusedError('storage-failed');
  const isSameUnlock = current !== null && unlockId === current;
  if (!isSameUnlock && !isOnLedgerAlone(root)) throw new SendRefusedError('locked');
  const mode = storedNetworkOf(root, networkId)?.chain.bitcoin.mode;
  if (!mode) throw new SendRefusedError('network-changed');
  if (!hasAccount(root, accountId, mode)) throw new SendRefusedError('account-changed');
  const change = changeInRoot(root, order);
  if (change) throw new SendRefusedError(change);
}
