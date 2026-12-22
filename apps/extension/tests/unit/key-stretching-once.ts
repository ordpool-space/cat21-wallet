/**
 * The two slow steps of opening a key, computed once per spec file and input:
 * the seed's decryption (PBKDF2, 100,000 rounds) and the mnemonic's seed
 * (PBKDF2, 2,048 rounds). Both are pure functions of their arguments, so a
 * spec that opens the same key in every test proves the same with them, and
 * derivation, signing and wiping still run for real. `key-access.spec.ts` runs
 * the two steps themselves every time.
 *
 * For `vi.mock`: `vi.mock('@stacks/encryption', decryptingOnce)` and
 * `vi.mock('@scure/bip39', seedingOnce)`.
 */
type Encryption = typeof import('@stacks/encryption');
type Bip39 = typeof import('@scure/bip39');

export async function decryptingOnce(importOriginal: <T>() => Promise<T>): Promise<Encryption> {
  const actual = await importOriginal<Encryption>();
  const answers = new Map<string, Promise<string>>();
  return {
    ...actual,
    decryptMnemonic(...args) {
      const key = JSON.stringify(args.map(String));
      const known = answers.get(key) ?? actual.decryptMnemonic(...args);
      answers.set(key, known);
      return known;
    },
  };
}

export async function seedingOnce(importOriginal: <T>() => Promise<T>): Promise<Bip39> {
  const actual = await importOriginal<Bip39>();
  const seeds = new Map<string, Uint8Array>();
  return {
    ...actual,
    mnemonicToSeedSync(...args) {
      const key = JSON.stringify(args);
      const seed = seeds.get(key) ?? actual.mnemonicToSeedSync(...args);
      seeds.set(key, seed);
      // A copy: key access wipes the one it gets.
      return seed.slice();
    },
  };
}
