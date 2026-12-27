import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

import { hasOtherPiece, ownPiecesIn, piecesIn } from './wallet-pieces';

/** Each content that was put aside has an entry of its own in the local storage. */
const PUT_ASIDE_PREFIX = 'cat21:put-aside:';

export function isPutAside(name: string) {
  return name.startsWith(PUT_ASIDE_PREFIX);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The fingerprints of the wallets in a state or in a record of the copy, `null` for a key without one. */
function fingerprintsIn(content: unknown): (string | null)[] {
  if (!isRecord(content)) return [];
  const { softwareKeys, wallet } = content;
  if (isRecord(softwareKeys) && isRecord(softwareKeys.entities))
    return Object.keys(softwareKeys.entities);
  const keys = isRecord(wallet) && Array.isArray(wallet.keys) ? wallet.keys : [];
  return keys.map((key: unknown) => (isRecord(key) && typeof key.id === 'string' ? key.id : null));
}

/**
 * The entry that keeps a whole content, so that it can be read again. Its name follows from the
 * content: a start that was broken off puts the same one aside once.
 */
export function asideOf(content: unknown) {
  const name = `${PUT_ASIDE_PREFIX}${bytesToHex(sha256(utf8ToBytes(JSON.stringify(content))))}`;
  return { name, entry: { fingerprints: fingerprintsIn(content), content } };
}

/**
 * The names of what goes when the words of `root` are stored under a new password: what was put
 * aside of the same words, and what holds no key and nothing else that may be of another wallet.
 * Another wallet stays there, and so does a key nobody can tell from another wallet's.
 */
export function goesWithNewPassword(entries: Record<string, unknown>, root: unknown) {
  const own = fingerprintsIn(root);
  return Object.keys(entries).filter(name => {
    const entry = entries[name];
    if (!isPutAside(name) || !isRecord(entry) || !Array.isArray(entry.fingerprints)) return false;
    if (entry.fingerprints.length === 0)
      return !hasOtherPiece(piecesIn(entry.content), ownPiecesIn(root));
    return entry.fingerprints.every(fingerprint => own.includes(fingerprint));
  });
}
