/**
 * The Secret Key a person entered to restore a wallet in place of the stored one. It is
 * held here and not in the store, because the store is written to the disk with the wallet
 * it changes to: until a password is set nothing of the stored wallet changes.
 */
import { assumedZeroFingerprint } from '@shared/utils';

interface PhraseToRestore {
  secretKey: string;
  /** The name of the stored wallet the person was told of. */
  replacedId: string;
  isSameWallet: boolean;
}

let phrase: PhraseToRestore | null = null;

export function keepPhraseToRestore(next: PhraseToRestore) {
  phrase = next;
}

export function phraseToRestore() {
  return phrase;
}

export function forgetPhraseToRestore() {
  phrase = null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function idsOf(slice: unknown): unknown[] | null {
  return isRecord(slice) && Array.isArray(slice.ids) ? slice.ids : null;
}

/**
 * How the stored wallet compares with the Secret Key of `fingerprint`. It is the same one
 * only when it is certain: one software key and one wallet in the present layout, both of
 * that fingerprint. A Ledger, an older layout or a key without a fingerprint is `unknown`.
 */
export function compareStoredWallet(
  root: unknown,
  fingerprint: string
): 'same' | 'other' | 'unknown' {
  if (!isRecord(root) || !isRecord(root.softwareKeys)) return 'unknown';
  if ('keys' in root || 'ledger' in root) return 'unknown';
  const { softwareKeys, wallets } = root;
  const keyIds = idsOf(softwareKeys);
  const walletIds = idsOf(wallets);
  if (keyIds?.length !== 1 || walletIds?.length !== 1) return 'unknown';
  const [id] = keyIds;
  if (typeof id !== 'string' || id === assumedZeroFingerprint) return 'unknown';
  if (walletIds[0] !== id || !isRecord(softwareKeys.entities)) return 'unknown';
  const key = softwareKeys.entities[id];
  if (!isRecord(key) || key.type !== 'software' || key.id !== id) return 'unknown';
  if (!/^[0-9a-f]{8}$/u.test(id)) return 'unknown';
  return id === fingerprint ? 'same' : 'other';
}
