import { SecretKeyNotOpenedError } from '@shared/crypto/secret-key-not-opened';
import { StoredWalletError } from '@shared/storage/wallet-of-window';

import {
  notFinishedOpeningText,
  passwordNotCheckedText,
  storageUnreadableText,
  twoWalletsText,
  walletChangedText,
  walletNotReadText,
} from './wallet-change-texts';

const notOpenedTexts = {
  'not-opened': 'The password you entered is invalid',
  unreadable:
    'The wallet could not read your encrypted Secret Key. This is not about your password. Do not remove or reset the wallet.',
  'not-checked': passwordNotCheckedText,
  'no-salt':
    'The wallet could not open your Secret Key with this password. If you are sure the password is right, do not remove or reset the wallet.',
  'no-stored-key': storageUnreadableText,
};

/* The password opened the Secret Key, so only a step after it can fail. A step of the storage
   says how it failed. */
function notFinishedText(error: unknown) {
  if (!(error instanceof StoredWalletError)) return notFinishedOpeningText;
  if (error.refusal === 'changed') return walletChangedText;
  if (error.refusal === 'unreadable') return storageUnreadableText;
  return notFinishedOpeningText;
}

const tryAgainTexts = [passwordNotCheckedText, notFinishedOpeningText, storageUnreadableText];

/** Whether the same password can be sent once more after this text. */
export function canBeSentAgain(text: string) {
  return tryAgainTexts.includes(text);
}

/**
 * What a person reads when a password did not lead to the Secret Key. It is called invalid
 * only when the key derived from it does not open the one that is there. `isRestoreOffered` is
 * for a page of a locked wallet: any other window can hold the last copy of the words.
 */
export function notOpenedText(error: unknown, hasTwoWallets: boolean, isRestoreOffered = false) {
  const reason = error instanceof SecretKeyNotOpenedError ? error.reason : 'unknown';
  // With two wallets under one salt a right password may fail to open one.
  if (reason === 'not-opened' && hasTwoWallets) return twoWalletsText;
  // Restoring one of two wallets would remove both.
  if (reason === 'unreadable' && isRestoreOffered && !hasTwoWallets) return walletNotReadText;
  return reason === 'unknown' ? notFinishedText(error) : notOpenedTexts[reason];
}

/**
 * The same where a window shows the Secret Key it holds: in the notice of an old window, and on
 * the page after a crash. That copy may be the last one, so no sentence here leads out of the
 * window or the browser.
 */
export function notOpenedInOldWindowText(error: unknown, hasTwoWallets: boolean) {
  const text = notOpenedText(error, hasTwoWallets);
  return text === storageUnreadableText ? notOpenedTexts.unreadable : text;
}
