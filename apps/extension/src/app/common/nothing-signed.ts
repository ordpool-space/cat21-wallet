import { SendRefusedError } from '@shared/cat21/send-refusals';

/** What a person reads when nothing was signed, all in one place. */
export const nothingSignedText =
  'Your wallet was changed in another window, so nothing was signed.';
export const stateUnreadableText =
  'The wallet could not read its own state, so nothing was signed. Try again.';
export const storageRefusesText =
  'The wallet could not save to its storage, so nothing was signed. Restart the browser and try again.';
export const otherOwnerText =
  'The wallet is on another account or network now, so nothing was signed this time. Start again.';
export const otherOwnerInRequestText =
  'The wallet is on another account or network now, so nothing was signed this time. Close this window and start again.';
export const deviceRefusedText = 'The operation on device was rejected';
export const signingCancelledText = 'User cancelled the signing operation';
/** For every cause that has no sentence of its own. */
const notSignedText = 'The transaction could not be signed, so this try sent nothing.';

const ownTexts = {
  'wallet-changed': nothingSignedText,
  'state-unreadable': stateUnreadableText,
  'storage-refuses': storageRefusesText,
  'other-owner': otherOwnerText,
  'other-owner-in-request': otherOwnerInRequestText,
  'device-refused': deviceRefusedText,
  cancelled: signingCancelledText,
};

/**
 * The sentence for the person, and the kind of the error for the log. The message of an
 * error without a sentence of its own is in neither: it can name addresses and amounts.
 */
export function whyNotSigned(error: unknown) {
  if (!(error instanceof Error)) return { text: notSignedText, kind: typeof error };
  // The signature was made, and dropped before anything was sent.
  if (error instanceof SendRefusedError) return { text: error.message, kind: error.reason };
  for (const [kind, text] of Object.entries(ownTexts))
    if (error.message === text) return { text, kind };
  return { text: notSignedText, kind: error.name };
}

/** The sentence about another account or network in the text of a failed action, null without one. */
export function otherOwnerSentenceIn(text: string): string | null {
  if (text.includes('spend-refused: account-changed')) return otherOwnerText;
  const sentences = [
    otherOwnerText,
    otherOwnerInRequestText,
    new SendRefusedError('account-changed').message,
    new SendRefusedError('network-changed').message,
  ];
  return sentences.find(sentence => text.includes(sentence)) ?? null;
}
