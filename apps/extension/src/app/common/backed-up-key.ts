/**
 * What this window knows of a Secret Key before a password is set: that the backup button was
 * pressed for it or a person entered it, and that it was made here. Each is held as a digest, so
 * no words stay here when a wallet is locked.
 */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

let backedUp: string | null = null;
let made: string | null = null;

function digestOf(secretKey: string) {
  return bytesToHex(sha256(utf8ToBytes(secretKey)));
}

export function keepBackedUp(secretKey: string) {
  backedUp = digestOf(secretKey);
}

export function isBackedUp(secretKey: string | null) {
  return secretKey !== null && digestOf(secretKey) === backedUp;
}

export function keepMade(secretKey: string) {
  made = digestOf(secretKey);
}

/** Words a person enters can be older than this window, also when it made the same ones. */
export function forgetMade() {
  made = null;
}

/** A Secret Key made here has no accounts from before. */
export function isMade(secretKey: string) {
  return digestOf(secretKey) === made;
}
