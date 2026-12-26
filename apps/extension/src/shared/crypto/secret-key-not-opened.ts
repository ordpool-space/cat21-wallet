/**
 * Why a password did not open an encrypted Secret Key.
 * - `no-stored-key`: there is none to open.
 * - `unreadable`: it does not open, and it has not the form the wallet writes.
 * - `not-checked`: no key was derived from the password, so nothing is known about it.
 * - `not-opened`: the key derived from the password does not open it.
 * - `no-salt`: none is stored, so no key can be derived, and the password alone does not
 *   open it.
 */
type NotOpenedReason = 'no-stored-key' | 'unreadable' | 'not-checked' | 'not-opened' | 'no-salt';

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
