import { SendRefusedError } from '@shared/cat21/send-refusals';
import type { SignedFor } from '@shared/cat21/signed-for';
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

/**
 * Right before a signature is made; its message is what the person reads. The account and
 * the network are compared with the stored ones, since a window can miss that another one
 * changed them. The account a site's request names counts in place of the active one only
 * while the wallet has it: its keys could be derived all the same.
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
  const isMissing = signedFor.isAccountNamedByRequest && !isAccountInRoot(root, signedFor);
  if (isMissing || changeInRoot(root, signedFor)) throw new Error(otherOwnerTextHere());
}

/**
 * Right before a finished signature is handed on, which can be minutes after the check
 * before it. When this rejects, the signature is dropped.
 */
export async function assertSignedForOwnWallet() {
  try {
    await assertOwnWallet();
  } catch (cause) {
    throw new SendRefusedError(isChanged(cause) ? 'wallet-changed' : 'storage-failed', { cause });
  }
}
