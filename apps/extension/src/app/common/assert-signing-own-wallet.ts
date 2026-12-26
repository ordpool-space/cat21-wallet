import { SendRefusedError, signatureNotGiven } from '@shared/cat21/send-refusals';
import type { OwnerChange, SignedFor } from '@shared/cat21/signed-for';
import { StoredWalletError, assertOwnWallet } from '@shared/storage/wallet-of-window';

import { type Unlock, isStillIn, unlockOfWindow } from '@app/store/unlock-id';
import { changeInRoot } from '@background/cat21/change-in-root';
import { isAccountInRoot, isOnLedgerAlone } from '@background/cat21/order-in-use';
import { isRootUnreadable } from '@background/cat21/stored-root';

import { noteMissedLock } from './missed-lock';
import { lockedText, nothingSignedText, stateUnreadableText } from './nothing-signed';
import { isWindowOfSite, otherOwnerTextHere } from './request-window';

function isChanged(cause: unknown) {
  return cause instanceof StoredWalletError && cause.refusal === 'changed';
}

/** What of the stored state speaks against a signature for `signedFor`, null for nothing. */
function changeSince(root: unknown, signedFor: SignedFor): OwnerChange | null {
  // The account a site's request names counts in place of the active one only while the
  // wallet has it: its keys could be derived all the same.
  const isMissing = signedFor.isAccountNamedByRequest && !isAccountInRoot(root, signedFor);
  return isMissing ? 'account-changed' : changeInRoot(root, signedFor);
}

/**
 * Whether the wallet was locked since `unlock`, also when it was unlocked again. Asked after the
 * stored state was looked at, so no wait is between this answer and the next step.
 */
async function isLockedSince(root: unknown, unlock: Unlock) {
  return !isOnLedgerAlone(root) && !(await isStillIn(unlock));
}

/**
 * Right before a signature is made; its message is what the person reads. The account and
 * the network are compared with the stored ones, and the unlock with the one of this moment,
 * since a window can miss that another one changed them. Answers the unlock the signature is
 * made in, for `assertSignedForOwnWallet`.
 */
export async function assertSigningOwnWallet(signedFor: SignedFor): Promise<Unlock> {
  const unlock = unlockOfWindow();
  let root: unknown;
  try {
    root = await assertOwnWallet();
  } catch (cause) {
    throw new Error(isChanged(cause) ? nothingSignedText : stateUnreadableText, { cause });
  }
  if (isRootUnreadable(root)) throw new Error(stateUnreadableText);
  if (changeSince(root, signedFor)) throw new Error(otherOwnerTextHere());
  const isLocked = await isLockedSince(root, unlock).catch((cause: unknown) => {
    throw new Error(stateUnreadableText, { cause });
  });
  if (isLocked) {
    noteMissedLock(lockedText);
    throw new Error(lockedText);
  }
  return unlock;
}

/**
 * Right before a finished signature is handed on, which can be minutes after the check
 * before it. It compares the same: the wallet, the account and the network the signature
 * was made for, and the unlock it was made in. When this rejects, the signature is dropped.
 */
export async function assertSignedForOwnWallet(signedFor: SignedFor, unlock: Unlock) {
  let root: unknown;
  try {
    root = await assertOwnWallet();
  } catch (cause) {
    throw new SendRefusedError(isChanged(cause) ? 'wallet-changed' : 'storage-failed', { cause });
  }
  if (isRootUnreadable(root)) throw new SendRefusedError('storage-failed');
  const change = changeSince(root, signedFor);
  if (change) throw new SendRefusedError(change);
  const isLocked = await isLockedSince(root, unlock).catch((cause: unknown) => {
    throw new SendRefusedError('storage-failed', { cause });
  });
  if (!isLocked) return;
  const refusal = new SendRefusedError('locked');
  noteMissedLock(isWindowOfSite() ? signatureNotGiven(refusal) : refusal.message);
  throw refusal;
}

/** Makes a signature between the two checks; one that fails the second is dropped. */
export async function signWhileUnlocked<T>(signedFor: SignedFor, sign: () => T | Promise<T>) {
  const unlock = await assertSigningOwnWallet(signedFor);
  const signed = await sign();
  await assertSignedForOwnWallet(signedFor, unlock);
  return signed;
}
