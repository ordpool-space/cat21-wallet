/**
 * The Secret Key the backup button was pressed for, or that a person entered. The page for the
 * password asks for it. It is held as a digest, so no words stay here when a wallet is locked.
 */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

let backedUp: string | null = null;

function digestOf(secretKey: string) {
  return bytesToHex(sha256(utf8ToBytes(secretKey)));
}

export function keepBackedUp(secretKey: string) {
  backedUp = digestOf(secretKey);
}

export function isBackedUp(secretKey: string | null) {
  return secretKey !== null && digestOf(secretKey) === backedUp;
}
