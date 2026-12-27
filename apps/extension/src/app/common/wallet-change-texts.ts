import { CopyInTheWayError } from '@shared/storage/beside-stored-wallet';
import { StoredWalletError } from '@shared/storage/wallet-of-window';

import type { phraseToRestore } from './phrase-to-restore';
import { passwordNotChangedText, walletNotReplacedText } from './second-copy-texts';

/** What a person reads when the stored wallet is not this window's any more, or was not changed. */
export const oldWindowText =
  'Another window changed the wallet in this browser. First write down the Secret Key of the wallet you see here, if you do not have it yet. Then reload: after that, this window may not be able to show it again.';
/** In the window of a request, which starts again on its site. */
export const oldRequestWindowText =
  'Another window changed the wallet in this browser. First write down the Secret Key of the wallet you see here, if you do not have it yet. Then close this window and start again on the site: after that, this wallet may not be shown again.';
/** Above the way to the Secret Key and the one to reload, on the page after a crash. */
export const beforeReloadText =
  'Before you reload, make sure you have your Secret Key written down.';
export const secretKeyNotShownText = "The Secret Key can't be shown here right now.";
const phraseNotSavedText =
  'Your wallet was changed in another window. This Secret Key was not saved in this browser.';
/** While a person types a Secret Key in a window that can't store it. */
export const typedNotSavedText =
  'This window will not save the Secret Key you type here. Make sure you have it written down, then open the wallet in a new window.';
/** Beside the way to words that are stored nowhere, in a window that can't store them any more. */
export const phraseOnlyHereText = `${phraseNotSavedText} Write it down now, this window may be the only place that shows it.`;
/** Below those words, while it is certain that no wallet is stored. */
export const inNewWindowText =
  'To use it, open the wallet in a new window and choose "Use existing key".';
/** Below those words, when another wallet is stored or nobody can say. */
export const keepBesideOtherWalletText =
  "Another wallet may be stored in this browser, so this one can't be added here now. Keep this Secret Key safe. Do not remove the other wallet unless you have its Secret Key too.";
/** For a window that shows the Secret Key of a wallet that was stored. */
export const walletChangedText = 'Your wallet was changed in another window.';
export const walletThereText = 'A wallet is already stored in this browser.';

const storageSilentText =
  'The wallet could not reach its storage, so nothing was changed. Restart the browser and try again.';
/** Beside words that are stored nowhere yet. */
export const unreadableWithWordsText =
  'The wallet could not read what is stored in this browser, so nothing was changed. Before you close this window, make sure you have your Secret Key written down. Then try again.';
/** On the welcome page of a window that holds no Secret Key. */
export const unreadableWithoutWordsText =
  'The wallet could not read what is stored in this browser, so nothing was changed. Try again. If this message stays, close the browser completely and open it again. Do not remove the extension: that would delete a wallet stored here.';
export const storageUnreadableText =
  'The wallet could not read what is stored in this browser, so nothing was changed. Restart the browser and try again.';
/** In place of every page, while what is stored was not read. */
export const stateUnreadableText =
  'The wallet could not read what is stored in this browser, so it stopped and deleted nothing. Reload to try again. If this message stays, close the browser completely and open it again. Do not remove the extension: that would delete a wallet stored here.';
/** In place of every page, while the stored wallet is damaged. Above "Reload" and "Sign out". */
export const walletDamagedText =
  "The wallet stored in this browser is damaged and can't be opened. Nothing was deleted. You can sign out to remove it from this browser. You can only get it back with its own Secret Key, the words you wrote down. This window can't show them, so sign out only if you have them.";
/** Beside a Secret Key that is not stored yet: a window that goes takes it along. */
const notSavedTryAgainText =
  'The wallet could not be saved. Write down your Secret Key before you close this window, then try again.';
const notSavedText =
  'The wallet could not be saved. Write down your Secret Key before you close this window.';
const notStoredText =
  'The wallet could not save your Secret Key, so nothing was stored. Your Secret Key stays the same. Try again.';
const saveUnknownText =
  'This browser did not confirm that your wallet was saved. Make sure you have your Secret Key written down, then close the browser completely and open it again.';
const removalUnknownText =
  'Your wallet could not be removed. It may still be stored in this browser. Try again.';

/** When no key could be derived from the password, so nothing is known about it. */
export const passwordNotCheckedText = 'The wallet could not check your password. Try again.';

/** When the password opened the Secret Key, and a step after it failed. */
export const notFinishedOpeningText =
  'The wallet could not finish this step. This is not about your password. Do not remove or reset the wallet. Try again.';

/** After a wrong password, where two wallets are stored under one salt. */
export const twoWalletsText =
  'Two wallets were saved in this browser at the same time, so your password may not open them. Do not remove or reset anything yet. First find the Secret Key you wrote down. If you wrote down two, keep both: only they can bring your wallets back.';

/**
 * For a wallet that was made or restored and is not known to be stored. `restored` is what was
 * typed in place of a stored wallet, which is still there when the copy was in the way.
 */
export function saveFailedText(error: unknown, restored: ReturnType<typeof phraseToRestore>) {
  if (error instanceof CopyInTheWayError && restored !== null)
    return restored.isSameWallet ? passwordNotChangedText : walletNotReplacedText;
  // Every step of the storage fails with its own error, so any other one came before it. What
  // fails after it is no failure of the saving, see `runAndGoOn`.
  if (!(error instanceof StoredWalletError)) return notStoredText;
  return {
    changed: phraseNotSavedText,
    unreadable: notSavedText,
    silent: notSavedTryAgainText,
    unknown: saveUnknownText,
  }[error.refusal];
}

/**
 * Whether the same Secret Key can be saved again: it is certain that nothing was written, and
 * the window still knows which wallet is stored.
 */
export function canSaveAgain(error: unknown) {
  return !(error instanceof StoredWalletError) || error.refusal === 'silent';
}

export function removalFailedText(error: unknown) {
  return {
    changed: walletChangedText,
    unreadable: storageUnreadableText,
    silent: storageSilentText,
    unknown: removalUnknownText,
  }[error instanceof StoredWalletError ? error.refusal : 'unknown'];
}

/** Before a wallet that is not known to be the stored one takes its place. */
const otherWalletEndText =
  ' If you go on, the stored wallet is removed from this browser. You can only get it back with its own Secret Key.';
export const otherWalletTexts = {
  other: `This Secret Key belongs to a different wallet than the one stored in this browser.${otherWalletEndText}`,
  unknown: `This Secret Key may belong to a different wallet than the one stored in this browser.${otherWalletEndText}`,
};
export const otherWalletTicks = {
  secretKey: 'I have the Secret Key of the stored wallet, or I do not need that wallet any more.',
  password: 'I understand that its password alone will not bring it back.',
};
