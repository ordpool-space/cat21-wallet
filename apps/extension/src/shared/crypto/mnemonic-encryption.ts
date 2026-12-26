import { bytesToHex, hexToBytes } from '@stacks/common';
import { decryptMnemonic as decrypt, encryptMnemonic as encrypt } from '@stacks/encryption';

import { getMnemonicRootKeyFingerprint } from '@leather.io/crypto';

import { deriveEncryptionKey } from './generate-encryption-key';
import { generateRandomHexString } from './generate-random-hex';
// HACK -- Cat21: see `SecretKeyNotOpenedError`.
import { SecretKeyNotOpenedError, notOpened } from './secret-key-not-opened';

interface EncryptMnemonicArgs {
  secretKey: string;
  password: string;
}

/**
 * HACK -- Cat21: the form @scure/bip39 reads words in. The letters of a pasted text can be
 * ligatures or full-width ones: they make the same wallet and come back as plain letters.
 */
function plainLetters(words: string) {
  return words.normalize('NFKD');
}

/**
 * HACK -- Cat21: opens what is to be stored as an unlock opens it, with a key derived anew
 * from the password and the salt beside it. Throws when that does not give the Secret Key,
 * so nothing is stored that its password does not open.
 */
async function assertOpens(
  { secretKey, password }: EncryptMnemonicArgs,
  stored: { salt: string; encryptedSecretKey: string }
) {
  const encryptionKey = await deriveEncryptionKey({ password, salt: stored.salt });
  const opened = await decrypt(stored.encryptedSecretKey, encryptionKey).catch(() => null);
  if (opened === null || plainLetters(opened) !== plainLetters(secretKey))
    throw new Error('The encrypted Secret Key did not open again');
}

export async function encryptMnemonic({ secretKey, password }: EncryptMnemonicArgs) {
  const salt = generateRandomHexString();
  /* HACK -- Cat21: see `SecretKeyNotOpenedError`. Upstream:
  const encryptionKey = await deriveEncryptionKey({ password, salt });
  */
  const encryptionKey = await deriveEncryptionKey({ password, salt }).catch(
    notOpened('not-checked')
  );
  const encryptedBuffer = await encrypt(secretKey, encryptionKey);
  /* HACK -- Cat21: see `assertOpens`. Upstream:
  return {
    salt,
    encryptedSecretKey: bytesToHex(encryptedBuffer),
    encryptionKey,
  };
  */
  const stored = { salt, encryptedSecretKey: bytesToHex(encryptedBuffer) };
  await assertOpens({ secretKey, password }, stored);
  return { ...stored, encryptionKey };
}

/**
 * HACK -- Cat21: what `encryptMnemonic` of @stacks/encryption writes, in bytes: a salt, an
 * HMAC-SHA256, and the entropy of the words in AES-CBC. Its padding fills the last block and
 * takes one of its own when that is full, so 12 to 21 words (16 to 28 bytes) take two blocks
 * and 24 words (32 bytes) take three.
 */
const writtenLengths = [2, 3].map(blocks => 16 + 32 + blocks * 16);

/**
 * Judged by the bytes @stacks/encryption makes of the text. It reads more than it writes, a
 * lost leading zero or 0x in front for example.
 */
function hasWrittenForm(encryptedSecretKey: string) {
  try {
    return writtenLengths.includes(hexToBytes(encryptedSecretKey).length);
  } catch {
    return false;
  }
}

/**
 * Decrypt an encrypted secret key. If no salt is present, then this encrypted key was
 * generated before introducing Argon2 hashing. If that is true, then
 * decrypt the secret key and re-encrypt it using an Argon2 hashed password.
 */
interface DecryptionMnemonic {
  encryptedSecretKey: string;
  password: string;
  salt?: string;
}
export async function decryptMnemonic({
  encryptedSecretKey,
  password,
  salt,
}: DecryptionMnemonic): Promise<{
  encryptedSecretKey: string;
  salt: string;
  secretKey: string;
  encryptionKey: string;
  fingerprint: string;
}> {
  // HACK -- Cat21: see `SecretKeyNotOpenedError`.
  if (typeof encryptedSecretKey !== 'string') throw new SecretKeyNotOpenedError('no-stored-key');
  if (encryptedSecretKey === '') throw new SecretKeyNotOpenedError('unreadable');
  // HACK -- Cat21: it only says why an entry did not open. One that opens is opened.
  const isWritten = hasWrittenForm(encryptedSecretKey);
  if (salt) {
    /* HACK -- Cat21: see `SecretKeyNotOpenedError`. Upstream:
    const encryptionKey = await deriveEncryptionKey({ password, salt });
    const secretKey = await decrypt(encryptedSecretKey, encryptionKey);
    */
    const encryptionKey = await deriveEncryptionKey({ password, salt }).catch(
      notOpened('not-checked')
    );
    const secretKey = await decrypt(encryptedSecretKey, encryptionKey).catch(
      notOpened(isWritten ? 'not-opened' : 'unreadable')
    );
    return {
      secretKey,
      encryptedSecretKey,
      salt,
      encryptionKey,
      fingerprint: getMnemonicRootKeyFingerprint(secretKey),
    };
  } else {
    /* HACK -- Cat21: see `SecretKeyNotOpenedError`. Upstream:
    const secretKey = await decrypt(encryptedSecretKey, password);
    */
    const secretKey = await decrypt(encryptedSecretKey, password).catch(
      notOpened(isWritten ? 'no-salt' : 'unreadable')
    );
    /* HACK -- Cat21: the password opened the entry, so it counts as checked, also when no key
       can be derived for the new one. Upstream:
    const newEncryptedKey = await encryptMnemonic({ secretKey, password });
    */
    const newEncryptedKey = await encryptMnemonic({ secretKey, password }).catch(
      (error: unknown) => {
        throw error instanceof SecretKeyNotOpenedError ? error.cause : error;
      }
    );
    return {
      secretKey,
      encryptedSecretKey: newEncryptedKey.encryptedSecretKey,
      salt: newEncryptedKey.salt,
      encryptionKey: newEncryptedKey.encryptionKey,
      fingerprint: getMnemonicRootKeyFingerprint(secretKey),
    };
  }
}
