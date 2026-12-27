import { assumedZeroFingerprint } from '@shared/utils';

import { holdsWallet } from './wallet-of-window';

/**
 * Whether the wallet of a Secret Key is stored, told by its fingerprint: the same words have
 * the same one under each password, while the name of the stored wallet (`walletIdOf`)
 * changes with the password.
 */
type WalletLook = 'stored' | 'gone' | 'unknown';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The fingerprint of the Secret Key an account (`<fingerprint>:<accountIndex>`) is of. */
export function fingerprintOf(accountId: string): string {
  return accountId.split(':')[0];
}

/**
 * `root` is the state as it is stored. `unknown` when it cannot tell: it cannot be
 * understood, it is of an older layout, or a wallet in it waits for the unlock that finds
 * its fingerprint out.
 *
 * @knipignore -- used in this file; exported for its spec.
 */
export function lookForWallet(root: unknown, fingerprint: string): WalletLook {
  if (!holdsWallet(root)) return 'gone';
  if (!isRecord(root) || !isRecord(root.wallets) || !isRecord(root.wallets.entities)) {
    return 'unknown';
  }
  const found = Object.values(root.wallets.entities).map(wallet =>
    isRecord(wallet) ? wallet.fingerprint : undefined
  );
  if (found.includes(fingerprint)) return 'stored';
  const isEachKnown = found.every(one => typeof one === 'string' && one !== assumedZeroFingerprint);
  return found.length > 0 && isEachKnown ? 'gone' : 'unknown';
}

/** Whether the wallet that made these own sends (`own-sends.ts`) is stored. */
export function lookForSender(root: unknown, ownSends: unknown): WalletLook {
  if (!holdsWallet(root)) return 'gone';
  if (!isRecord(ownSends) || !Array.isArray(ownSends.sends)) return 'unknown';
  const looks = ownSends.sends.map((send: unknown) =>
    isRecord(send) && typeof send.accountId === 'string'
      ? lookForWallet(root, fingerprintOf(send.accountId))
      : 'unknown'
  );
  return looks.find(look => look !== 'gone') ?? 'gone';
}
