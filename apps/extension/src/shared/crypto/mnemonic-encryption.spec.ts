import { describe, expect, it, vi } from 'vitest';

import { deriveEncryptionKey } from './generate-encryption-key';
import { decryptMnemonic, encryptMnemonic } from './mnemonic-encryption';

vi.mock('./generate-encryption-key', () => ({ deriveEncryptionKey: vi.fn() }));

/** BIP39 reference vector. */
const secretKey = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const password = 'the first passphrase with 9 Words!';
const key = 'ab'.repeat(48);

describe('why a password gave no Secret Key', () => {
  it.each([
    ['stored', () => encryptMnemonic({ secretKey, password })],
    ['opened', () => decryptMnemonic({ encryptedSecretKey: '00', password, salt: 'salt' })],
  ])('is "not checked" when no key is derived while one is %s', async (_, step) => {
    const cause = new Error('no memory');
    vi.mocked(deriveEncryptionKey).mockRejectedValue(cause);
    await expect(step()).rejects.toEqual(
      expect.objectContaining({ name: 'SecretKeyNotOpenedError', reason: 'not-checked', cause })
    );
  });

  it('is "not opened" when the derived key is another one', async () => {
    vi.mocked(deriveEncryptionKey).mockResolvedValue(key);
    const { encryptedSecretKey, salt } = await encryptMnemonic({ secretKey, password });
    const opened = await decryptMnemonic({ encryptedSecretKey, password, salt });
    expect(opened.secretKey).toBe(secretKey);
    vi.mocked(deriveEncryptionKey).mockResolvedValue('cd'.repeat(48));
    await expect(decryptMnemonic({ encryptedSecretKey, password, salt })).rejects.toEqual(
      expect.objectContaining({ name: 'SecretKeyNotOpenedError', reason: 'not-opened' })
    );
  });
});

describe('the words of a new wallet', () => {
  it.todo('are stored in whatever letters they were entered');
  it.todo('are not stored when others come back');
});
