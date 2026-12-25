import { bytesToHex } from '@stacks/common';
import { decryptMnemonic as decrypt, encryptMnemonic as encrypt } from '@stacks/encryption';

import { getMnemonicRootKeyFingerprint } from '@leather.io/crypto';

import { deriveEncryptionKey } from './generate-encryption-key';
import { generateRandomHexString } from './generate-random-hex';
// HACK -- Cat21: see `decryptMnemonic`.
import { notOpened } from './secret-key-not-opened';

interface EncryptMnemonicArgs {
  secretKey: string;
  password: string;
}
export async function encryptMnemonic({ secretKey, password }: EncryptMnemonicArgs) {
  const salt = generateRandomHexString();
  /* HACK -- Cat21: see `decryptMnemonic`. Upstream:
  const encryptionKey = await deriveEncryptionKey({ password, salt });
  */
  const encryptionKey = await deriveEncryptionKey({ password, salt }).catch(
    notOpened('not-checked')
  );
  const encryptedBuffer = await encrypt(secretKey, encryptionKey);
  return {
    salt,
    encryptedSecretKey: bytesToHex(encryptedBuffer),
    encryptionKey,
  };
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
  if (salt) {
    /* HACK -- Cat21: a password without a derived key was not checked, which is told apart
       from one whose key does not open the entry. Upstream:
    const encryptionKey = await deriveEncryptionKey({ password, salt });
    const secretKey = await decrypt(encryptedSecretKey, encryptionKey);
    */
    const encryptionKey = await deriveEncryptionKey({ password, salt }).catch(
      notOpened('not-checked')
    );
    const secretKey = await decrypt(encryptedSecretKey, encryptionKey).catch(
      notOpened('not-opened')
    );
    return {
      secretKey,
      encryptedSecretKey,
      salt,
      encryptionKey,
      fingerprint: getMnemonicRootKeyFingerprint(secretKey),
    };
  } else {
    const secretKey = await decrypt(encryptedSecretKey, password);
    const newEncryptedKey = await encryptMnemonic({ secretKey, password });
    return {
      secretKey,
      encryptedSecretKey: newEncryptedKey.encryptedSecretKey,
      salt: newEncryptedKey.salt,
      encryptionKey: newEncryptedKey.encryptionKey,
      fingerprint: getMnemonicRootKeyFingerprint(secretKey),
    };
  }
}
