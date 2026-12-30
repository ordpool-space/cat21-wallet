import { createHash } from 'node:crypto';

/**
 * The public key in the manifest of a released wallet, and the id Chrome makes of it. The stored
 * wallet belongs to that id. Without a key Chrome takes the id from the folder, so a release
 * unpacked in another folder would open without the wallet. Any other build has no such key, so
 * it never reads or writes the stored wallet of a release.
 *
 * `null` stands for "no key is chosen": `check-release.js` refuses every release then.
 */
export const releaseIdentity = null;

/** The id Chrome gives an extension with this key: 32 hex digits of its SHA-256, 0-f as a-p. */
export function extensionIdOf(key) {
  return createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/gu, digit => String.fromCharCode(97 + parseInt(digit, 16)));
}
