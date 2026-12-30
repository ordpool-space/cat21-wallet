import { loadPasswordWorker } from '@tests/unit/password-worker';
import { afterEach, expect, it, vi } from 'vitest';

/**
 * @test-kind integration
 * Real:   argon2-browser, both sides of the password worker, the encryption of the Secret Key
 * Faked:  the browser's `Worker`
 * Proves: the key a password gives is a fixed value, so a stored wallet opens
 */
const password = 'a pässword 21 🐈 long enough';
const storedWallet = {
  salt: '942d4753d17216d8eaa8127314cebd27',
  encryptedSecretKey:
    '9fe4eb0f9407848581037e0958e45827843ad63e7b22303b35e7a2506f8a8ae08fdfb21a464b8fe30a4b83058121658365ae389f7097382111c99434f7967181f475cc3e5d7c6eeea7028ccc39168f54',
};

afterEach(() => vi.unstubAllGlobals());

it('a stored wallet opens with its password and no other', { timeout: 120_000 }, async () => {
  const { decryptMnemonic } = await loadPasswordWorker('real');
  expect(await decryptMnemonic({ ...storedWallet, password })).toMatchObject({
    // A published test vector of BIP39: no wallet anyone uses.
    secretKey: `${'abandon '.repeat(11)}about`,
    // Argon2id, 44 passes, 32 MiB, one lane, 48 bytes; the same one OpenSSL gives.
    encryptionKey:
      '36949a5e6ec15f042112e2a2d0bc093506a6a3e75322c606a96adbd95fe8a4fb329727b2d99a7e1cc4c71487aa41211e',
  });
  await expect(decryptMnemonic({ ...storedWallet, password: `${password}x` })).rejects.toThrow();
});
