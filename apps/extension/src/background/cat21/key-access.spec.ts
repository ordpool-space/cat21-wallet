import { hex } from '@scure/base';
import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';
import { decryptMnemonic, encryptMnemonic } from '@stacks/encryption';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  deriveNativeSegwitAccountFromRootKeychain,
  deriveTaprootAccount,
  getNativeSegwitPaymentFromAddressIndex,
  getTaprootPaymentFromAddressIndex,
} from '@leather.io/bitcoin';
import { deriveRootKeychainFromMnemonicSync } from '@leather.io/crypto';

import { KeyAccessError, isWalletUnlocked, readAccountPublic, withAccountKeys } from './key-access';

// The module's own decryption, observed: the same function, a spy around it.
vi.mock('@stacks/encryption', async importOriginal => {
  const actual = await importOriginal<typeof import('@stacks/encryption')>();
  return { ...actual, decryptMnemonic: vi.fn(actual.decryptMnemonic) };
});

// The BIP39 test mnemonic of BIP84 and BIP86. Their published receiving
// addresses (m/84'/0'/0'/0/0, m/84'/0'/0'/0/1 and m/86'/0'/0'/0/0, mainnet)
// are what the wallet's account 0 derives, or, for /0/1, does not sign for.
const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const BIP84_FIRST_ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const BIP84_SECOND_ADDRESS = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';
const BIP86_FIRST_ADDRESS = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const SESSION_KEY = 'a-session-key-for-the-spec';
const FINGERPRINT = '73c5da0a';
const ACCOUNT_0 = { accountId: `${FINGERPRINT}:0`, network: 'mainnet' as const };
const realDeriveChild = HDKey.prototype.deriveChild;

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(decryptMnemonic).mockClear();
});

async function storedRoot(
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

function areas(root: unknown, opts: { unlocked?: boolean; sessionKey?: string } = {}) {
  const unlocked = opts.unlocked ?? true;
  const session = {
    getKeys: vi.fn(() => Promise.resolve(unlocked ? ['encryptionKey'] : [])),
    get: vi.fn((key: string) =>
      Promise.resolve(
        unlocked && key === 'encryptionKey' ? { encryptionKey: opts.sessionKey ?? SESSION_KEY } : {}
      )
    ),
  };
  const local = { get: vi.fn((key: string) => Promise.resolve({ [key]: root })) };
  return { session, local };
}

/**
 * Every HD key the module makes during a call: the root (`fromMasterSeed`) and
 * each child (`deriveChild`). `failAt` makes the n-th derivation throw.
 */
function watchHdKeys(failAt?: number) {
  const made: HDKey[] = [];
  const fromMasterSeed = HDKey.fromMasterSeed.bind(HDKey);
  vi.spyOn(HDKey, 'fromMasterSeed').mockImplementation((seed, versions) => {
    const key = fromMasterSeed(seed, versions);
    made.push(key);
    return key;
  });
  let calls = 0;
  vi.spyOn(HDKey.prototype, 'deriveChild').mockImplementation(function (
    this: HDKey,
    index: number
  ) {
    calls += 1;
    if (calls === failAt) throw new Error('Invalid tweak');
    const child = realDeriveChild.call(this, index);
    made.push(child);
    return child;
  });
  return made;
}

describe('key access: public values for the read tools', () => {
  it('derives the account-0 payment and ordinals addresses of the stored seed, and only public values', async () => {
    const { session, local } = areas(await storedRoot());
    const pub = await readAccountPublic({ session, local });
    expect(pub.paymentAddress).toBe(BIP84_FIRST_ADDRESS);
    expect(pub.ordinalsAddress).toBe(BIP86_FIRST_ADDRESS);
    expect(Object.keys(pub).sort()).toEqual([
      'network',
      'ordinalsAddress',
      'ordinalsPublicKey',
      'paymentAddress',
      'paymentPublicKey',
    ]);
    expect(pub.paymentPublicKey).toMatch(/^0[23][0-9a-f]{64}$/);
  });

  it.each([
    ['mainnet', 'mainnet', 0],
    ['mainnet', 'mainnet', 1],
    ['testnet', 'testnet', 1],
    ['sbtcDevenv', 'regtest', 2],
  ] as const)(
    'on network %s (mode %s), account %i matches the derivation the popup uses',
    async (networkId, mode, accountIndex) => {
      const { session, local } = areas(await storedRoot({ networkId, accountIndex }));
      const pub = await readAccountPublic({ session, local });
      const root = deriveRootKeychainFromMnemonicSync(MNEMONIC);
      const segwit = deriveNativeSegwitAccountFromRootKeychain(root, mode)(accountIndex);
      const taproot = deriveTaprootAccount(root, mode)(accountIndex);
      expect(pub.network).toBe(mode);
      expect(pub.paymentAddress).toBe(
        getNativeSegwitPaymentFromAddressIndex(segwit.keychain.deriveChild(0).deriveChild(0), mode)
          .address
      );
      expect(pub.ordinalsAddress).toBe(
        getTaprootPaymentFromAddressIndex(taproot.keychain.deriveChild(0).deriveChild(0), mode)
          .address
      );
    }
  );
});

describe('key access: refusals', () => {
  it('answers locked while the session holds no encryptionKey, without reading a value or decrypting', async () => {
    const { session, local } = areas(await storedRoot(), { unlocked: false });
    await expect(readAccountPublic({ session, local })).rejects.toEqual(
      new KeyAccessError('locked')
    );
    expect(session.get).not.toHaveBeenCalled();
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('isWalletUnlocked checks only that the key exists', async () => {
    const { session } = areas(null);
    expect(await isWalletUnlocked(session)).toBe(true);
    expect(session.get).not.toHaveBeenCalled();
  });

  it('refuses a Ledger account before decrypting', async () => {
    const { session, local } = areas(await storedRoot({ walletType: 'ledger' }));
    await expect(readAccountPublic({ session, local })).rejects.toEqual(
      new KeyAccessError('ledger-account')
    );
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('refuses a network it cannot name before decrypting, instead of mainnet keys', async () => {
    const { session, local } = areas(await storedRoot({ networkId: 'nowhere' }));
    await expect(readAccountPublic({ session, local })).rejects.toEqual(
      new KeyAccessError('unknown-network')
    );
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('refuses no-active-account and no-software-key from the stored state', async () => {
    const root = await storedRoot();
    const noAccount = areas({ ...root, active: { account: null } });
    await expect(readAccountPublic(noAccount)).rejects.toEqual(
      new KeyAccessError('no-active-account')
    );
    const keyless = areas({ ...root, softwareKeys: { ids: [], entities: {} } });
    await expect(readAccountPublic(keyless)).rejects.toEqual(new KeyAccessError('no-software-key'));
  });

  it('refuses a signer for another account than the one the caller checked, before decrypting', async () => {
    const { session, local } = areas(await storedRoot({ accountIndex: 1 }));
    const run = vi.fn(() => Promise.resolve());
    await expect(withAccountKeys({ session, local }, ACCOUNT_0, run)).rejects.toEqual(
      new KeyAccessError('account-changed')
    );
    expect(run).not.toHaveBeenCalled();
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('refuses a signer when the active network is not the one the caller checked', async () => {
    const { session, local } = areas(await storedRoot({ networkId: 'testnet' }));
    const run = vi.fn(() => Promise.resolve());
    await expect(withAccountKeys({ session, local }, ACCOUNT_0, run)).rejects.toEqual(
      new KeyAccessError('account-changed')
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('turns a storage failure into a typed error', async () => {
    const { session } = areas(null);
    const local = { get: vi.fn(() => Promise.reject(new Error('quota'))) };
    await expect(readAccountPublic({ session, local })).rejects.toEqual(
      new KeyAccessError('storage-failed')
    );
  });

  it('a wrong session key is decrypt-failed', async () => {
    const { session, local } = areas(await storedRoot(), { sessionKey: 'not-the-key' });
    await expect(readAccountPublic({ session, local })).rejects.toEqual(
      new KeyAccessError('decrypt-failed')
    );
  });

  it('a decryption error leaves without its text', async () => {
    vi.mocked(decryptMnemonic).mockRejectedValueOnce(new Error(`bad key for ${MNEMONIC}`));
    const { session, local } = areas(await storedRoot());
    const refusal: unknown = await readAccountPublic({ session, local }).catch(e => e);
    expect(refusal).toEqual(new KeyAccessError('decrypt-failed'));
    expect(String(refusal)).not.toContain('abandon');
    expect(refusal instanceof Error ? String(refusal.stack) : '').not.toContain('abandon');
  });
});

describe('key access: nothing outlives the call', () => {
  it.each(['returns', 'throws'] as const)(
    'wipes every HD key it made, the root and each intermediate, when the call %s',
    async outcome => {
      const made = watchHdKeys();
      const { session, local } = areas(await storedRoot());
      const call = withAccountKeys({ session, local }, ACCOUNT_0, () => {
        expect(made.every(k => k.privateKey)).toBe(true);
        return outcome === 'throws'
          ? Promise.reject(new Error('caller failed'))
          : Promise.resolve();
      });
      if (outcome === 'throws') await expect(call).rejects.toThrow('caller failed');
      else await call;
      // the root, m/84'/0'/0' and m/86'/0'/0' (3 levels each), 0/0 under each account (2 each)
      expect(made).toHaveLength(11);
      expect(made.filter(k => k.privateKey)).toEqual([]);
    }
  );

  it('wipes the keys it derived for signing too', async () => {
    const made = watchHdKeys();
    const { session, local } = areas(await storedRoot());
    await withAccountKeys({ session, local }, ACCOUNT_0, account => {
      account.signInputs(spendOf([OWN]), 'all');
      return Promise.resolve();
    });
    // the 11 of the call, plus change and address level for the one input
    expect(made).toHaveLength(13);
    expect(made.filter(k => k.privateKey)).toEqual([]);
  });

  it('a failing derivation is derive-failed and still wipes what was made', async () => {
    const made = watchHdKeys(4);
    const { session, local } = areas(await storedRoot());
    await expect(
      withAccountKeys({ session, local }, ACCOUNT_0, () => Promise.resolve())
    ).rejects.toEqual(new KeyAccessError('derive-failed'));
    expect(made.length).toBeGreaterThan(0);
    expect(made.filter(k => k.privateKey)).toEqual([]);
  });

  it("passes the caller's own error through unchanged", async () => {
    const { session, local } = areas(await storedRoot());
    const own = new Error('policy said no');
    await expect(
      withAccountKeys({ session, local }, ACCOUNT_0, () => Promise.reject(own))
    ).rejects.toBe(own);
  });

  it('a signer kept past its call refuses to sign', async () => {
    const { session, local } = areas(await storedRoot());
    let kept: { signInputs(psbt: Uint8Array, i: 'all'): unknown } | null = null;
    await withAccountKeys({ session, local }, ACCOUNT_0, account => {
      kept = account;
      return Promise.resolve();
    });
    expect(() => kept?.signInputs(new Uint8Array(), 'all')).toThrow(
      new KeyAccessError('signer-expired')
    );
  });
});

const OWN = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_FIRST_ADDRESS));
const OWN_TAPROOT = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP86_FIRST_ADDRESS));
const NOT_SIGNED_FOR = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_SECOND_ADDRESS));

function spendOf(scripts: Uint8Array[], sighashType?: number) {
  const tx = new btc.Transaction({ allowUnknownInputs: true });
  scripts.forEach((script, i) =>
    tx.addInput({
      txid: hex.decode(
        String(i + 1)
          .padStart(2, '0')
          .repeat(32)
      ),
      index: 0,
      witnessUtxo: { script, amount: 10_000n },
      ...(sighashType === undefined ? {} : { sighashType }),
    })
  );
  tx.addOutputAddress(BIP84_FIRST_ADDRESS, 9_000n, btc.NETWORK);
  return tx.toPSBT();
}

describe('key access: signing', () => {
  async function signing(
    check: (account: { signInputs(psbt: Uint8Array, i: number[] | 'all'): btc.Transaction }) => void
  ) {
    const { session, local } = areas(await storedRoot());
    await withAccountKeys({ session, local }, ACCOUNT_0, account => {
      check(account);
      return Promise.resolve();
    });
  }

  it('signs a native-segwit input with the payment key, so it finalizes', async () => {
    await signing(account => {
      const tx = account.signInputs(spendOf([OWN]), 'all');
      tx.finalize();
      expect(tx.isFinal).toBe(true);
    });
  });

  it('signs a taproot input that lacks its internal key with the ordinals key, so it finalizes', async () => {
    await signing(account => {
      const tx = account.signInputs(spendOf([OWN_TAPROOT]), 'all');
      tx.finalize();
      expect(tx.isFinal).toBe(true);
    });
  });

  it('signs only the inputs it is given, and leaves the others alone', async () => {
    await signing(account => {
      const tx = account.signInputs(spendOf([NOT_SIGNED_FOR, OWN]), [1]);
      expect(tx.getInput(0).partialSig).toBeUndefined();
      expect(tx.getInput(1).partialSig).toHaveLength(1);
    });
  });

  it('refuses an input it is asked for but cannot sign with the index-0 key', async () => {
    await signing(account => {
      expect(() => account.signInputs(spendOf([NOT_SIGNED_FOR]), [0])).toThrow(
        new KeyAccessError('sign-failed')
      );
    });
  });

  it('refuses an input whose sighash is outside the allowed list', async () => {
    await signing(account => {
      expect(() =>
        account.signInputs(spendOf([OWN], btc.SigHash.SINGLE_ANYONECANPAY), 'all')
      ).toThrow(new KeyAccessError('sign-failed'));
    });
  });

  it('turns a library error on the way to a signature into sign-failed, never its text', async () => {
    // btc-signer throws from updateInput, e.g. "Wrong signature hash output
    // type" when another input carries an unknown sighash.
    vi.spyOn(btc.Transaction.prototype, 'updateInput').mockImplementation(() => {
      throw new Error('Wrong signature hash output type: 0');
    });
    await signing(account => {
      const refusal = (() => {
        try {
          account.signInputs(spendOf([OWN_TAPROOT]), 'all');
          return null;
        } catch (err) {
          return err;
        }
      })();
      expect(refusal).toEqual(new KeyAccessError('sign-failed'));
      expect(String(refusal)).not.toContain('Wrong signature');
    });
  });

  it('refuses another address type, an index outside the PSBT, and bytes that are no PSBT', async () => {
    const p2pkh = btc.OutScript.encode(
      btc.Address(btc.NETWORK).decode('1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH')
    );
    await signing(account => {
      expect(() => account.signInputs(spendOf([p2pkh]), 'all')).toThrow(
        new KeyAccessError('unsupported-input')
      );
      expect(() => account.signInputs(spendOf([OWN]), [5])).toThrow(
        new KeyAccessError('unsupported-input')
      );
      expect(() => account.signInputs(new Uint8Array([1, 2, 3]), 'all')).toThrow(
        new KeyAccessError('invalid-psbt')
      );
    });
  });
});
