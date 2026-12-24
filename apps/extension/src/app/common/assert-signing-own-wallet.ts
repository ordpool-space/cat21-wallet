import { StoredWalletError, assertOwnWallet } from '@shared/storage/wallet-of-window';

import { nothingSignedText, stateUnreadableText } from './nothing-signed';

/** Right before a signature is made or handed out; its message is what the person reads. */
export async function assertSigningOwnWallet() {
  try {
    await assertOwnWallet();
  } catch (cause) {
    const isChanged = cause instanceof StoredWalletError && cause.refusal === 'changed';
    throw new Error(isChanged ? nothingSignedText : stateUnreadableText, { cause });
  }
}
