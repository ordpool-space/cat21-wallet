/**
 * Test fixtures for key access and the background signer: a stored wallet root
 * with the BIP39 test mnemonic of BIP84 and BIP86, and in-memory session and
 * local storage areas. Their published receiving addresses (m/84'/0'/0'/0/0,
 * m/84'/0'/0'/0/1 and m/86'/0'/0'/0/0, mainnet) are what the wallet's
 * account 0 derives, or, for /0/1, does not sign for.
 */
import { hex } from '@scure/base';
import { encryptMnemonic } from '@stacks/encryption';
import { vi } from 'vitest';

import { UNLOCKED_KEY, UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';

export const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
export const BIP84_FIRST_ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
export const BIP84_SECOND_ADDRESS = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';
export const BIP86_FIRST_ADDRESS = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
export const SESSION_KEY = 'a-session-key-for-the-spec';
export const UNLOCK_ID = 'the-unlock-of-the-spec';
export const FINGERPRINT = '73c5da0a';

export async function storedRoot(
  opts: { walletType?: 'software' | 'ledger'; networkId?: string; accountIndex?: number } = {}
) {
  const encrypted = await encryptMnemonic(MNEMONIC, SESSION_KEY);
  return {
    networks: { currentNetworkId: opts.networkId ?? 'mainnet', ids: [], entities: {} },
    active: { account: { fingerprint: FINGERPRINT, accountIndex: opts.accountIndex ?? 0 } },
    wallets: {
      ids: [FINGERPRINT],
      entities: {
        [FINGERPRINT]: { fingerprint: FINGERPRINT, type: opts.walletType ?? 'software' },
      },
    },
    softwareKeys: {
      ids: [FINGERPRINT],
      entities: { [FINGERPRINT]: { id: FINGERPRINT, encryptedSecretKey: hex.encode(encrypted) } },
    },
  };
}

export function areas(root: unknown, opts: { unlocked?: boolean; sessionKey?: string } = {}) {
  // What `initalizeWalletSession` writes; a locked wallet has none of the entries.
  const held: Record<string, unknown> =
    (opts.unlocked ?? true)
      ? {
          encryptionKey: opts.sessionKey ?? SESSION_KEY,
          [UNLOCKED_KEY]: true,
          [UNLOCK_ID_KEY]: UNLOCK_ID,
        }
      : {};
  const session = {
    get: vi.fn((key: string) => Promise.resolve(key in held ? { [key]: held[key] } : {})),
  };
  const local = { get: vi.fn((key: string) => Promise.resolve({ [key]: root })) };
  return { session, local };
}
