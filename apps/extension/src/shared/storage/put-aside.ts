import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

import { otherPieces, piecesIn, piecesInState, walletPartsOf } from './wallet-pieces';

/** Each content that was put aside has an entry of its own in the local storage. */
const PUT_ASIDE_PREFIX = 'cat21:put-aside:';

export function isPutAside(name: string) {
  return name.startsWith(PUT_ASIDE_PREFIX);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The keys in a state or in a record of the copy, with the salt beside them. */
function keysIn(content: unknown): { salt: unknown; keys: { id: unknown; key: unknown }[] } {
  if (!isRecord(content)) return { salt: undefined, keys: [] };
  const { softwareKeys, wallet } = content;
  if (isRecord(softwareKeys) && isRecord(softwareKeys.entities)) {
    const keys = Object.entries(softwareKeys.entities).map(([id, key]) => ({ id, key }));
    return { salt: softwareKeys.salt, keys };
  }
  if (!isRecord(wallet) || !Array.isArray(wallet.keys)) return { salt: undefined, keys: [] };
  const keys = wallet.keys.map((key: unknown) => ({ id: isRecord(key) ? key.id : null, key }));
  return { salt: wallet.salt, keys };
}

/** The fingerprints of the wallets in a state or in a record of the copy, `null` for a key without one. */
function fingerprintsIn(content: unknown): (string | null)[] {
  return keysIn(content).keys.map(({ id }) => (typeof id === 'string' ? id : null));
}

/** Whether something is in it that may be of another wallet than the one its keys are of. */
function hasPieceBesideKeys(content: unknown, root: unknown) {
  const isState = isRecord(content) && '_persist' in content && 'softwareKeys' in content;
  const { salt, keys } = keysIn(content);
  const named = keys.length === 0 ? [] : [salt];
  // With an older password they are other ones than those that are stored.
  for (const { key } of keys) if (isRecord(key)) named.push(key.encryptedSecretKey);
  const own = [...named, ...piecesIn(walletPartsOf(root))];
  return otherPieces(isState ? piecesInState(content) : piecesIn(content), own).length > 0;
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
    const isOwn = entry.fingerprints.every(fingerprint => own.includes(fingerprint));
    return isOwn && !hasPieceBesideKeys(entry.content, root);
  });
}
