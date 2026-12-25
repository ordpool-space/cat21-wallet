/**
 * Why a password did not open an encrypted Secret Key.
 * - `not-checked`: no key was derived from the password, so nothing is known about it.
 * - `not-opened`: the key derived from the password does not open it.
 */
type NotOpenedReason = 'not-checked' | 'not-opened';

export class SecretKeyNotOpenedError extends Error {
  override name = 'SecretKeyNotOpenedError';
  constructor(
    readonly reason: NotOpenedReason,
    options?: ErrorOptions
  ) {
    super(`The encrypted Secret Key was not opened: ${reason}`, options);
  }
}

export function notOpened(reason: NotOpenedReason) {
  return (cause: unknown): never => {
    throw new SecretKeyNotOpenedError(reason, { cause });
  };
}
