import { SEND_REFUSALS, SendRefusedError } from '@shared/cat21/send-refusals';

/** What a person reads when nothing was signed, all in one place. */
export const nothingSignedText =
  'Your wallet was changed in another window, so nothing was signed.';
export const stateUnreadableText =
  'The wallet could not read its own state, so nothing was signed. Try again.';
export const otherOwnerText =
  'The wallet is on another account or network now, so nothing was signed this time. Start again.';
export const otherOwnerInRequestText =
  'The wallet is on another account or network now, so nothing was signed this time. Close this window and start again.';
/** Only where the lock came first: a signature that is dropped has `SendRefusedError('locked')`. */
export const lockedText = 'The wallet was locked, so nothing was signed.';
export const deviceRefusedText = 'The operation on device was rejected';
export const signingCancelledText = 'User cancelled the signing operation';
/** For every cause that has no sentence of its own. */
const notSignedText = 'The transaction could not be signed, so this try sent nothing.';

/**
 * Every sentence for a cause of its own.
 * @knipignore -- used in this file; exported for its spec.
 */
export const ownTexts = {
  'wallet-changed': nothingSignedText,
  'state-unreadable': stateUnreadableText,
  'other-owner': otherOwnerText,
  'other-owner-in-request': otherOwnerInRequestText,
  locked: lockedText,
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

/**
 * The sentence that says why nothing was signed or sent in the text of a failed action, null
 * without one. A signature the person cancelled is not among them: the SDK's sentence for it
 * (`describeTxFailure`) also says that nothing was sent. Of an action that `isSigned`, which
 * only its sending can stop, no sentence says that nothing was signed.
 */
export function stoppedSentenceIn(
  text: string,
  { isSigned }: { isSigned: boolean }
): string | null {
  const signingSentences = Object.values(ownTexts).filter(
    sentence => sentence !== signingCancelledText
  );
  const sentences = [
    ...(isSigned ? [] : signingSentences),
    ...SEND_REFUSALS.map(reason => new SendRefusedError(reason).message),
  ];
  return sentences.find(sentence => text.includes(sentence)) ?? null;
}
