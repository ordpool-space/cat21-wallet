import { SendRefusedError } from '@shared/cat21/send-refusals';
import { StoredWalletError, assertOwnWallet } from '@shared/storage/wallet-of-window';

import { nothingSignedText, stateUnreadableText } from './nothing-signed';

function isChanged(cause: unknown) {
  return cause instanceof StoredWalletError && cause.refusal === 'changed';
}

/** Right before a signature is made; its message is what the person reads. */
export async function assertSigningOwnWallet() {
  try {
    await assertOwnWallet();
  } catch (cause) {
    throw new Error(isChanged(cause) ? nothingSignedText : stateUnreadableText, { cause });
  }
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
