import { SendRefusedError, signatureNotGiven } from '@shared/cat21/send-refusals';

/** The finished signature is not one for what the request showed, so nobody gets it. */
export class SignatureDiffersError extends Error {
  override name = 'SignatureDiffersError';
}

/**
 * What the page after a request for a signature is opened with when the site gets none.
 * `hasSignature` says that the signer handed one out. One the signer drops itself comes as
 * one of the two errors, so the heading does not say that signing failed there either.
 */
export function noSignatureState(error: unknown, { hasSignature }: { hasSignature: boolean }) {
  const isDropped =
    hasSignature || error instanceof SendRefusedError || error instanceof SignatureDiffersError;
  return {
    message: signatureNotGiven(error),
    title: isDropped ? 'Request not completed' : 'Failed to sign',
  };
}
