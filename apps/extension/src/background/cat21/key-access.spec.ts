import { hex } from '@scure/base';
import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';
import { decryptMnemonic } from '@stacks/encryption';
import {
  BIP84_FIRST_ADDRESS,
  BIP84_SECOND_ADDRESS,
  BIP86_FIRST_ADDRESS,
  FINGERPRINT,
  MNEMONIC,
  areas,
  storedRoot,
  unreadableRoots,
} from '@tests/unit/key-access-fixtures';
import { verifyBip322Signature } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  deriveNativeSegwitAccountFromRootKeychain,
  deriveTaprootAccount,
  getNativeSegwitPaymentFromAddressIndex,
  getTaprootPaymentFromAddressIndex,
} from '@leather.io/bitcoin';
import { deriveRootKeychainFromMnemonicSync } from '@leather.io/crypto';

import { UNLOCKED_KEY } from '@shared/storage/unlocked-key';

import {
  type AccountSigning,
  KeyAccessError,
  isWalletUnlocked,
  readAccountPublic,
  withAccountKeys,
} from './key-access';

// The module's own decryption, observed: the same function, a spy around it.
vi.mock('@stacks/encryption', async importOriginal => {
  const actual = await importOriginal<typeof import('@stacks/encryption')>();
  return { ...actual, decryptMnemonic: vi.fn(actual.decryptMnemonic) };
});

const ACCOUNT_0 = { accountId: `${FINGERPRINT}:0`, network: 'mainnet' as const };
const realDeriveChild = HDKey.prototype.deriveChild;

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(decryptMnemonic).mockClear();
});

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
  it('pinned to an account, refuses another active account', async () => {
    const { session, local } = areas(await storedRoot({ accountIndex: 1 }));
    await expect(readAccountPublic({ session, local }, ACCOUNT_0)).rejects.toEqual(
      new KeyAccessError('account-changed')
    );
    const pinned = await readAccountPublic(areas(await storedRoot()), ACCOUNT_0);
    expect(pinned.paymentAddress).toBe(BIP84_FIRST_ADDRESS);
  });

  it('derives the account-0 payment and ordinals addresses of the stored seed, and only public values', async () => {
    const { session, local } = areas(await storedRoot());
    const pub = await readAccountPublic({ session, local }, null);
    expect(pub.paymentAddress).toBe(BIP84_FIRST_ADDRESS);
    expect(pub.ordinalsAddress).toBe(BIP86_FIRST_ADDRESS);
    expect(Object.keys(pub).sort()).toEqual([
      'nativeSegwitDescriptor',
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
      const pub = await readAccountPublic({ session, local }, null);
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

describe('key access: the payment descriptor for the coin reads', () => {
  it.each([
    ['mainnet', 'mainnet', 0],
    ['testnet', 'testnet', 1],
    ['sbtcDevenv', 'regtest', 2],
  ] as const)(
    "on network %s (mode %s), account %i: the popup's native-segwit descriptor, public part only",
    async (networkId, mode, accountIndex) => {
      const { session, local } = areas(await storedRoot({ networkId, accountIndex }));
      const pub = await readAccountPublic({ session, local }, null);
      const root = deriveRootKeychainFromMnemonicSync(MNEMONIC);
      const segwit = deriveNativeSegwitAccountFromRootKeychain(root, mode)(accountIndex);
      expect(pub.nativeSegwitDescriptor).toBe(`wpkh(${segwit.keychain.publicExtendedKey})`);
      expect(pub.nativeSegwitDescriptor).not.toContain(segwit.keychain.privateExtendedKey);
    }
  );
});

describe('key access: refusals', () => {
  it('answers locked while the session holds no encryptionKey, without reading the key or decrypting', async () => {
    const { session, local } = areas(await storedRoot(), { unlocked: false });
    await expect(readAccountPublic({ session, local }, null)).rejects.toEqual(
      new KeyAccessError('locked')
    );
    expect(session.get.mock.calls).toEqual([[UNLOCKED_KEY]]);
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('answers locked when the session says unlocked and holds no key', async () => {
    const { local } = areas(await storedRoot());
    const session = {
      get: (key: string) => Promise.resolve(key === UNLOCKED_KEY ? { [UNLOCKED_KEY]: true } : {}),
    };
    await expect(readAccountPublic({ session, local }, null)).rejects.toEqual(
      new KeyAccessError('locked')
    );
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('isWalletUnlocked checks only that the key exists', async () => {
    const { session } = areas(null);
    expect(await isWalletUnlocked(session)).toBe(true);
    expect(session.get.mock.calls).toEqual([[UNLOCKED_KEY]]);
  });

  it('refuses a Ledger account before decrypting', async () => {
    const { session, local } = areas(await storedRoot({ walletType: 'ledger' }));
    await expect(readAccountPublic({ session, local }, null)).rejects.toEqual(
      new KeyAccessError('ledger-account')
    );
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('refuses a network it cannot name before decrypting, instead of mainnet keys', async () => {
    const { session, local } = areas(await storedRoot({ networkId: 'nowhere' }));
    await expect(readAccountPublic({ session, local }, null)).rejects.toEqual(
      new KeyAccessError('unknown-network')
    );
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('refuses no-active-account and no-software-key from the stored state', async () => {
    const root = await storedRoot();
    const noAccount = areas({ ...root, active: { account: null } });
    await expect(readAccountPublic(noAccount, null)).rejects.toEqual(
      new KeyAccessError('no-active-account')
    );
    const keyless = areas({ ...root, softwareKeys: { ids: [], entities: {} } });
    await expect(readAccountPublic(keyless, null)).rejects.toEqual(
      new KeyAccessError('no-software-key')
    );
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

  it('does not take a state it cannot understand for one without an account', async () => {
    for (const [name, root] of await unreadableRoots()) {
      await expect(readAccountPublic(areas(root), null), name).rejects.toEqual(
        new KeyAccessError('storage-failed')
      );
    }
    await expect(readAccountPublic(areas(undefined), null)).rejects.toEqual(
      new KeyAccessError('no-active-account')
    );
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('turns a storage failure into a typed error', async () => {
    const { session } = areas(null);
    const local = { get: vi.fn(() => Promise.reject(new Error('quota'))) };
    await expect(readAccountPublic({ session, local }, null)).rejects.toEqual(
      new KeyAccessError('storage-failed')
    );
  });

  it('a wrong session key is decrypt-failed', async () => {
    const { session, local } = areas(await storedRoot(), { sessionKey: 'not-the-key' });
    await expect(readAccountPublic({ session, local }, null)).rejects.toEqual(
      new KeyAccessError('decrypt-failed')
    );
  });

  it('a decryption error leaves without its text', async () => {
    vi.mocked(decryptMnemonic).mockRejectedValueOnce(new Error(`bad key for ${MNEMONIC}`));
    const { session, local } = areas(await storedRoot());
    const refusal: unknown = await readAccountPublic({ session, local }, null).catch(e => e);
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
      account.signInputs(spendOf([OWN]), [0]);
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
    let kept: { signInputs(psbt: Uint8Array, i: number[]): unknown } | null = null;
    await withAccountKeys({ session, local }, ACCOUNT_0, account => {
      kept = account;
      return Promise.resolve();
    });
    expect(() => kept?.signInputs(new Uint8Array(), [0])).toThrow(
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

describe('key access: a message signed with the ordinals key', () => {
  it('signs BIP-322 simple with the ordinals key: the SDK verifier accepts it for that address and message only', async () => {
    const { session, local } = areas(await storedRoot());
    const message = 'Cat21 session: I control me, valid until then';
    const signature = await withAccountKeys({ session, local }, ACCOUNT_0, account =>
      account.signOrdinalsMessage(message)
    );
    expect(
      verifyBip322Signature({ address: BIP86_FIRST_ADDRESS, message, signatureBase64: signature })
    ).toEqual({ ok: true });
    expect(
      verifyBip322Signature({
        address: BIP86_FIRST_ADDRESS,
        message: `${message}.`,
        signatureBase64: signature,
      }).ok
    ).toBe(false);
  });

  it('a signer kept past its call refuses to sign a message', async () => {
    const { session, local } = areas(await storedRoot());
    const held: { account: AccountSigning | null } = { account: null };
    await withAccountKeys({ session, local }, ACCOUNT_0, account => {
      held.account = account;
      return Promise.resolve();
    });
    await expect(held.account?.signOrdinalsMessage('late')).rejects.toEqual(
      new KeyAccessError('signer-expired')
    );
  });
});

describe('key access: signing', () => {
  async function signing(
    check: (account: { signInputs(psbt: Uint8Array, i: number[]): btc.Transaction }) => void
  ) {
    const { session, local } = areas(await storedRoot());
    await withAccountKeys({ session, local }, ACCOUNT_0, account => {
      check(account);
      return Promise.resolve();
    });
  }

  it('signs a native-segwit input with the payment key, so it finalizes', async () => {
    await signing(account => {
      const tx = account.signInputs(spendOf([OWN]), [0]);
      tx.finalize();
      expect(tx.isFinal).toBe(true);
    });
  });

  it('signs a taproot input that lacks its internal key with the ordinals key, so it finalizes', async () => {
    await signing(account => {
      const tx = account.signInputs(spendOf([OWN_TAPROOT]), [0]);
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

  it('signs with the default type and ALL, and with no other', async () => {
    const { ALL, ALL_ANYONECANPAY, DEFAULT, NONE, NONE_ANYONECANPAY, SINGLE, SINGLE_ANYONECANPAY } =
      btc.SigHash;
    await signing(account => {
      for (const type of [DEFAULT, ALL]) {
        expect(() => account.signInputs(spendOf([OWN], type), [0])).not.toThrow();
      }
      for (const type of [NONE, SINGLE, ALL_ANYONECANPAY, NONE_ANYONECANPAY, SINGLE_ANYONECANPAY]) {
        expect(() => account.signInputs(spendOf([OWN], type), [0])).toThrow(
          new KeyAccessError('sign-failed')
        );
      }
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
          account.signInputs(spendOf([OWN_TAPROOT]), [0]);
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
      expect(() => account.signInputs(spendOf([p2pkh]), [0])).toThrow(
        new KeyAccessError('unsupported-input')
      );
      expect(() => account.signInputs(spendOf([OWN]), [5])).toThrow(
        new KeyAccessError('unsupported-input')
      );
      expect(() => account.signInputs(new Uint8Array([1, 2, 3]), [0])).toThrow(
        new KeyAccessError('invalid-psbt')
      );
    });
  });
});
