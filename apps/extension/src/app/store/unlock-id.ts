import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';

import type { SignedFor } from '@shared/cat21/signed-for';
import { UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';

/**
 * The unlock this window's keys come from, and the one each signature of it was
 * made in. What was signed is sent only while the wallet is still in that unlock
 * (`assertOrderInUse`), also when the window missed that the wallet was locked, and
 * when it was unlocked again here with the signed transaction still on the screen.
 */
let unlockId: string | null = null;
/** By the transaction without its signatures, which is the same before and after signing. */
const unlockOfSigned = new Map<string, string | null>();
/** The account and the network of each, which another one in the window does not change. */
const signedForOf = new Map<string, SignedFor>();
let isFollowing = false;

/**
 * Another window that stood at the password too starts the next unlock without a
 * lock in between, so its id takes the place of this one. Once the entry is
 * removed the wallet was locked, and no later id belongs to what this window has.
 */
function followUnlock(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  if (area !== 'session' || !Object.hasOwn(changes, UNLOCK_ID_KEY)) return;
  const { oldValue, newValue } = changes[UNLOCK_ID_KEY];
  if (typeof oldValue !== 'string') return;
  const next = typeof newValue === 'string' ? newValue : null;
  if (unlockId === oldValue) unlockId = next;
  for (const [tx, id] of unlockOfSigned) if (id === oldValue) unlockOfSigned.set(tx, next);
}

/** Keeps the id that is written or read together with the key of this window's keys. */
export function keepUnlockId(id: unknown): void {
  if (!isFollowing) {
    chrome.storage.onChanged.addListener(followUnlock);
    isFollowing = true;
  }
  unlockId = typeof id === 'string' ? id : null;
}

/**
 * Notes, before a PSBT is signed, that its signature belongs to the unlock of this moment,
 * and the account and the network it is signed for.
 */
export function noteSigning(psbt: Uint8Array, signedFor: SignedFor): void {
  const tx = bytesToHex(btc.Transaction.fromPSBT(psbt).unsignedTx);
  unlockOfSigned.set(tx, unlockId);
  signedForOf.set(tx, signedFor);
}

/** Whether this window has begun a signature. */
export function hasSignedHere() {
  return unlockOfSigned.size > 0;
}

function withoutSignatures(rawTx: string): string {
  const tx = btc.Transaction.fromRaw(hexToBytes(rawTx), {
    allowUnknownInputs: true,
    allowUnknownOutputs: true,
    disableScriptCheck: true,
  });
  return bytesToHex(tx.unsignedTx);
}

/** The unlock a finished transaction was signed in; null without one, as on a Ledger alone. */
export function unlockIdOf(rawTx: string): string | null {
  return unlockOfSigned.get(withoutSignatures(rawTx)) ?? null;
}

/** What a finished transaction was signed for; null when this window did not see it signed. */
export function signedForIn(rawTx: string): SignedFor | null {
  return signedForOf.get(withoutSignatures(rawTx)) ?? null;
}
