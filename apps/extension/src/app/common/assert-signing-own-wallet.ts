import { SendRefusedError } from '@shared/cat21/send-refusals';
import type { OwnerChange, SignedFor } from '@shared/cat21/signed-for';
import {
  StoredWalletError,
  assertOwnWallet,
  isWithoutStoredId,
} from '@shared/storage/wallet-of-window';

import { changeInRoot } from '@background/cat21/change-in-root';
import { isAccountInRoot } from '@background/cat21/order-in-use';
import { isRootUnreadable } from '@background/cat21/stored-root';

import { nothingSignedText, stateUnreadableText, storageRefusesText } from './nothing-signed';
import { otherOwnerTextHere } from './request-window';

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
 * Right before a signature is made; its message is what the person reads. The account and
 * the network are compared with the stored ones, since a window can miss that another one
 * changed them.
 */
export async function assertSigningOwnWallet(signedFor: SignedFor) {
  let root: unknown;
  try {
    root = await assertOwnWallet();
  } catch (cause) {
    if (isWithoutStoredId()) throw new Error(storageRefusesText, { cause });
    throw new Error(isChanged(cause) ? nothingSignedText : stateUnreadableText, { cause });
  }
  if (isRootUnreadable(root)) throw new Error(stateUnreadableText);
  if (changeSince(root, signedFor)) throw new Error(otherOwnerTextHere());
}

/**
 * Right before a finished signature is handed on, which can be minutes after the check
 * before it. It compares the same: the wallet, the account and the network the signature
 * was made for. When this rejects, the signature is dropped.
 */
export async function assertSignedForOwnWallet(signedFor: SignedFor) {
  let root: unknown;
  try {
    root = await assertOwnWallet();
  } catch (cause) {
    throw new SendRefusedError(isChanged(cause) ? 'wallet-changed' : 'storage-failed', { cause });
  }
  if (isRootUnreadable(root)) throw new SendRefusedError('storage-failed');
  const change = changeSince(root, signedFor);
  if (change) throw new SendRefusedError(change);
}
