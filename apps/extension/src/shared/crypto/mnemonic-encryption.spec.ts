import { decryptMnemonic as decrypt } from '@stacks/encryption';
import { plainWords, withFullWidth, withLigatures } from '@tests/unit/words-in-other-letters';
import { describe, expect, it, vi } from 'vitest';

import { deriveEncryptionKey } from './generate-encryption-key';
import { decryptMnemonic, encryptMnemonic } from './mnemonic-encryption';

vi.mock('./generate-encryption-key', () => ({ deriveEncryptionKey: vi.fn() }));
vi.mock('@stacks/encryption', async importOriginal => {
  const original = await importOriginal<typeof import('@stacks/encryption')>();
  return { ...original, decryptMnemonic: vi.fn(original.decryptMnemonic) };
});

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
  it.each([
    ['plain ones', plainWords],
    ['ligatures', withLigatures],
    ['full-width ones', withFullWidth],
  ])('are stored when they were entered with %s', async (_, entered) => {
    vi.mocked(deriveEncryptionKey).mockResolvedValue(key);
    const stored = await encryptMnemonic({ secretKey: entered, password });
    const opened = await decryptMnemonic({ ...stored, password });
    expect(opened.secretKey).toBe(plainWords);
  });

  it.each([
    ['another Secret Key', secretKey],
    ['the same words in another order', plainWords.split(' ').reverse().join(' ')],
    ['capital letters', plainWords.toUpperCase()],
    ['one more space', plainWords.replace(' ', '  ')],
    ['no word', ''],
  ])('are not stored when the encrypted ones open as %s', async (_, other) => {
    vi.mocked(deriveEncryptionKey).mockResolvedValue(key);
    vi.mocked(decrypt).mockResolvedValueOnce(other);
    await expect(encryptMnemonic({ secretKey: withLigatures, password })).rejects.toThrow(
      'The encrypted Secret Key did not open again'
    );
  });
});
