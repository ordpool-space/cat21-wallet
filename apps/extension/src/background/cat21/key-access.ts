/**
 * Key access: outside the popup's unlock and session restore, the only place
 * that turns the wallet's session key into private keys (B-31, plan "The
 * background runs the agent, without a popup").
 *
 * The session key lies in `chrome.storage.session.encryptionKey` while the
 * wallet is unlocked; the encrypted seed of each software wallet lies in the
 * stored redux root (`softwareKeys`). Per call, this module decrypts the seed
 * of the active account with the function the popup's session restore uses,
 * derives the account's native-segwit (payment) and taproot (ordinals) keys,
 * hands the caller what it asked for, and drops everything when the call ends.
 *
 * What leaves the module:
 *   - `readAccountPublic`: public values only (addresses, public keys, the
 *     native-segwit account descriptor, network), for the read tools and the
 *     background's coin reads.
 *   - `withAccountKeys`: a signer (transaction inputs, and BIP-322 messages
 *     with the ordinals key) that works only until its callback returns,
 *     for the autonomous signer, which runs every check (NMH origin, agent
 *     mode, policy, limits) for one account before it calls this and names
 *     that account and its network; a switch in between is refused.
 *
 * What is wiped: every HD key on the way from the root to a signing key is
 * derived one level at a time and its private key bytes zeroed
 * (`wipePrivateData`) when the call ends, the root included; the BIP39 seed
 * bytes are zeroed as soon as the root exists. What is only dropped, because
 * JavaScript cannot overwrite it: the decrypted mnemonic and the session key
 * (strings), the private keys' bigint copies inside the library, and the HMAC
 * buffers of the root derivation. This is best effort, not a guarantee.
 *
 * Errors leave as `KeyAccessError` with a fixed reason, never with the text of
 * the error underneath; an error the caller's own callback throws passes
 * through as thrown. Locked means no `encryptionKey` in
 * `chrome.storage.session`; the entry written and removed with it says whether
 * it is there (`isWalletUnlocked`), so that question does not read the key.
 */
import { hex } from '@scure/base';
import { HARDENED_OFFSET, HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { decryptMnemonic } from '@stacks/encryption';

import {
  createBitcoinAddress,
  defaultAllowedSighashTypes,
  getInputPaymentType,
  getNativeSegwitPaymentFromAddressIndex,
  getTaprootPaymentFromAddressIndex,
  makeNativeSegwitAccountDerivationPath,
  makeTaprootAccountDerivationPath,
  signBip322MessageSimple,
} from '@leather.io/bitcoin';
import { extractAddressIndexFromPath, extractChangeIndexFromPath } from '@leather.io/crypto';
import { type BitcoinNetworkModes, bitcoinNetworkToNetworkMode } from '@leather.io/models';

import { getAssumedZeroIndexSigningConfig } from '@shared/crypto/bitcoin/signer-config';
import { UNLOCKED_KEY, UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';

import { decodeWalletProbeState } from './decode-wallet-probe-state';
import { isRootUnreadable } from './stored-root';

const SESSION_KEY = 'encryptionKey';
const ROOT_KEY = 'persist:root';

export type KeyAccessRefusal =
  | 'locked'
  | 'storage-failed'
  | 'no-active-account'
  | 'unknown-network'
  | 'ledger-account'
  | 'no-software-key'
  | 'account-changed'
  | 'decrypt-failed'
  | 'derive-failed'
  | 'invalid-psbt'
  | 'unsupported-input'
  | 'sign-failed'
  | 'signer-expired';

/** A refusal with a fixed reason; the error underneath never reaches its text. */
export class KeyAccessError extends Error {
  constructor(public readonly refusal: KeyAccessRefusal) {
    super(refusal);
    this.name = 'KeyAccessError';
  }
}

/** The parts of `chrome.storage.session` / `.local` the module reads. */
interface StorageAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
}

interface KeyAccessDeps {
  session: StorageAreaLike;
  local: StorageAreaLike;
}

export interface AccountPublic {
  network: BitcoinNetworkModes;
  paymentAddress: string;
  /** 33-byte compressed public key, hex. */
  paymentPublicKey: string;
  ordinalsAddress: string;
  /** 33-byte compressed public key, hex. */
  ordinalsPublicKey: string;
  /**
   * `wpkh(<account xpub>)`, the native-segwit account's public descriptor in
   * the form the popup hands the UTXO service, so the background reads the
   * same coin set with the same cat protection. Public part only.
   */
  nativeSegwitDescriptor: string;
}

export interface AccountSigning extends AccountPublic {
  /**
   * Signs the given inputs (or every input) of a PSBT with the account's keys
   * and returns the transaction, not finalized. Each input is signed with the
   * key its address type names: native segwit with the payment key, taproot
   * with the ordinals key (its internal key added when missing, as the popup
   * does). An input of any other type, or one this account cannot sign, is
   * refused. The caller names every input to sign explicitly, after checking
   * they are this account's (the background signer does). Valid only until the
   * `withAccountKeys` callback returns.
   */
  signInputs(psbt: Uint8Array, inputIndexes: number[]): btc.Transaction;
  /**
   * A BIP-322 simple signature (base64) of `message` with the ordinals key, the
   * key of `ordinalsAddress`. The caller decides which messages it signs (the
   * background signer signs only the orderbook's session message for this
   * address). Valid only until the `withAccountKeys` callback returns.
   */
  signOrdinalsMessage(message: string): Promise<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function entityOf(slice: unknown, id: string): Record<string, unknown> | undefined {
  if (!isRecord(slice) || !isRecord(slice.entities)) return undefined;
  const entity = slice.entities[id];
  return isRecord(entity) ? entity : undefined;
}

async function readArea(area: StorageAreaLike, key: string): Promise<unknown> {
  try {
    return (await area.get(key))[key];
  } catch {
    throw new KeyAccessError('storage-failed');
  }
}

/** Whether the wallet is unlocked: the session key exists. Its value is not read. */
export async function isWalletUnlocked(session: StorageAreaLike): Promise<boolean> {
  return (await readArea(session, UNLOCKED_KEY)) === true;
}

function isUnlockId(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** The id of the unlock the wallet is in; null while it is locked. */
export async function readUnlockId(session: StorageAreaLike): Promise<string | null> {
  const id = await readArea(session, UNLOCK_ID_KEY);
  return isUnlockId(id) ? id : null;
}

/**
 * Locks a session that holds a key without an id: nobody can tell since when
 * that wallet is unlocked, so nothing would be sent from it. The person unlocks once.
 */
export async function lockSessionWithoutId(
  session: Record<'get', (keys: string[]) => Promise<Record<string, unknown>>> & {
    remove(keys: string[]): Promise<void>;
  }
): Promise<void> {
  // One read, so an unlock that falls in between is seen whole or not at all.
  const stored = await session.get([SESSION_KEY, UNLOCK_ID_KEY]);
  if (stored[SESSION_KEY] === undefined || isUnlockId(stored[UNLOCK_ID_KEY])) return;
  await session.remove([SESSION_KEY, UNLOCKED_KEY, UNLOCK_ID_KEY]);
}

/** The active software account and its encrypted seed, or the refusal. */
async function readActiveSoftwareAccount(local: StorageAreaLike): Promise<{
  accountId: string;
  accountIndex: number;
  encryptedSecretKey: string;
  network: BitcoinNetworkModes;
}> {
  const root = await readArea(local, ROOT_KEY);
  if (isRootUnreadable(root)) throw new KeyAccessError('storage-failed');
  if (!isRecord(root)) throw new KeyAccessError('no-active-account');
  const { accountId, bitcoinNetwork } = decodeWalletProbeState(root);
  const [fingerprint, index] = accountId.split(':');
  const accountIndex = Number(index);
  if (!fingerprint || !Number.isInteger(accountIndex)) {
    throw new KeyAccessError('no-active-account');
  }
  // A network the decoder cannot name would be guessed as mainnet; the popup
  // could be on another one, and keys of the wrong network must not sign.
  if (bitcoinNetwork === null) throw new KeyAccessError('unknown-network');
  const wallet = entityOf(root.wallets, fingerprint);
  if (wallet?.type === 'ledger') throw new KeyAccessError('ledger-account');
  if (wallet?.type !== 'software') throw new KeyAccessError('no-software-key');
  const encryptedSecretKey = entityOf(root.softwareKeys, fingerprint)?.encryptedSecretKey;
  if (typeof encryptedSecretKey !== 'string') throw new KeyAccessError('no-software-key');
  return {
    accountId,
    accountIndex,
    encryptedSecretKey,
    network: bitcoinNetworkToNetworkMode(bitcoinNetwork),
  };
}

/**
 * Derives `path` (`m/84'/0'/0'`, or relative `0/0`) one level at a time from
 * `parent`, handing every key it makes to `keep`, so each is wiped later.
 */
function deriveLevels(parent: HDKey, path: string, keep: (key: HDKey) => void): HDKey {
  let key = parent;
  for (const level of path.split('/')) {
    if (level === 'm') continue;
    const hardened = level.endsWith("'");
    const digits = hardened ? level.slice(0, -1) : level;
    if (!/^\d+$/u.test(digits)) throw new KeyAccessError('derive-failed');
    const index = Number(digits);
    key = key.deriveChild(hardened ? index + HARDENED_OFFSET : index);
    keep(key);
  }
  return key;
}

/** The account (and its network) a caller checked policy and limits for. */
export interface ExpectedAccount {
  /** `<fingerprint>:<accountIndex>` */
  accountId: string;
  network: BitcoinNetworkModes;
}

async function openAccount<T>(
  deps: KeyAccessDeps,
  expected: ExpectedAccount | null,
  run: (account: AccountSigning) => Promise<T>
): Promise<T> {
  if (!(await isWalletUnlocked(deps.session))) throw new KeyAccessError('locked');
  const account = await readActiveSoftwareAccount(deps.local);
  if (
    expected !== null &&
    (account.accountId !== expected.accountId || account.network !== expected.network)
  ) {
    throw new KeyAccessError('account-changed');
  }
  const sessionKey = await readArea(deps.session, SESSION_KEY);
  if (typeof sessionKey !== 'string') throw new KeyAccessError('locked');

  let mnemonic: string;
  try {
    mnemonic = await decryptMnemonic(account.encryptedSecretKey, sessionKey);
  } catch {
    throw new KeyAccessError('decrypt-failed');
  }

  const derived: HDKey[] = [];
  function keep(key: HDKey) {
    derived.push(key);
  }
  let open = true;
  try {
    let signing: AccountSigning;
    try {
      const seed = mnemonicToSeedSync(mnemonic);
      let rootKeychain: HDKey;
      try {
        rootKeychain = HDKey.fromMasterSeed(seed);
      } finally {
        seed.fill(0);
      }
      keep(rootKeychain);
      const segwitAccount = deriveLevels(
        rootKeychain,
        makeNativeSegwitAccountDerivationPath(account.network, account.accountIndex),
        keep
      );
      const taprootAccount = deriveLevels(
        rootKeychain,
        makeTaprootAccountDerivationPath(account.network, account.accountIndex),
        keep
      );
      const segwitZero = deriveLevels(segwitAccount, '0/0', keep);
      const taprootZero = deriveLevels(taprootAccount, '0/0', keep);
      const paymentAddress = getNativeSegwitPaymentFromAddressIndex(
        segwitZero,
        account.network
      ).address;
      const ordinalsAddress = getTaprootPaymentFromAddressIndex(
        taprootZero,
        account.network
      ).address;
      if (!segwitZero.publicKey || !taprootZero.publicKey || !paymentAddress || !ordinalsAddress) {
        throw new KeyAccessError('derive-failed');
      }
      signing = {
        network: account.network,
        paymentAddress,
        paymentPublicKey: hex.encode(segwitZero.publicKey),
        ordinalsAddress,
        ordinalsPublicKey: hex.encode(taprootZero.publicKey),
        nativeSegwitDescriptor: `wpkh(${segwitAccount.publicExtendedKey})`,
        signInputs(psbt, inputIndexes) {
          if (!open) throw new KeyAccessError('signer-expired');
          try {
            return signWithAccount(psbt, inputIndexes, {
              network: account.network,
              accountIndex: account.accountIndex,
              segwitAccount,
              taprootAccount,
              keep,
            });
          } catch (err) {
            // A library error on the way to a signature: its text never leaves.
            if (err instanceof KeyAccessError) throw err;
            throw new KeyAccessError('sign-failed');
          }
        },
        async signOrdinalsMessage(message) {
          if (!open) throw new KeyAccessError('signer-expired');
          try {
            // The virtual BIP-322 transaction spends the ordinals address, so
            // the account signer signs its one input with the ordinals key.
            const { signature } = await signBip322MessageSimple({
              message,
              address: createBitcoinAddress(ordinalsAddress),
              network: account.network,
              signPsbt: virtualToSign =>
                Promise.resolve(
                  signWithAccount(virtualToSign.toBuffer(), [0], {
                    network: account.network,
                    accountIndex: account.accountIndex,
                    segwitAccount,
                    taprootAccount,
                    keep,
                  })
                ),
            });
            return signature;
          } catch (err) {
            if (err instanceof KeyAccessError) throw err;
            throw new KeyAccessError('sign-failed');
          }
        },
      };
    } catch (err) {
      // A library check on the way (a derivation, a payment encoding): its
      // text never leaves.
      if (err instanceof KeyAccessError) throw err;
      throw new KeyAccessError('derive-failed');
    }
    return await run(signing);
  } finally {
    open = false;
    for (const key of derived) key.wipePrivateData();
  }
}

/**
 * Runs `run` with the keys of the account `expected` names (the account and
 * network the caller checked policy and limits for), and wipes them when it
 * returns or throws. Another active account or network is refused
 * (`account-changed`).
 */
export async function withAccountKeys<T>(
  deps: KeyAccessDeps,
  expected: ExpectedAccount,
  run: (account: AccountSigning) => Promise<T>
): Promise<T> {
  return openAccount(deps, expected, run);
}

/**
 * The public values of the active account, for the read tools (`expected`
 * null) or pinned to the account and network a caller checked (`expected`
 * set; another account or network is refused, `account-changed`). Nothing
 * private leaves.
 */
export async function readAccountPublic(
  deps: KeyAccessDeps,
  expected: ExpectedAccount | null
): Promise<AccountPublic> {
  return openAccount(deps, expected, account =>
    Promise.resolve({
      network: account.network,
      paymentAddress: account.paymentAddress,
      paymentPublicKey: account.paymentPublicKey,
      ordinalsAddress: account.ordinalsAddress,
      ordinalsPublicKey: account.ordinalsPublicKey,
      nativeSegwitDescriptor: account.nativeSegwitDescriptor,
    })
  );
}

function signWithAccount(
  psbt: Uint8Array,
  inputIndexes: number[],
  args: {
    network: BitcoinNetworkModes;
    accountIndex: number;
    segwitAccount: HDKey;
    taprootAccount: HDKey;
    keep(key: HDKey): void;
  }
): btc.Transaction {
  let tx: btc.Transaction;
  try {
    tx = btc.Transaction.fromPSBT(psbt);
  } catch {
    throw new KeyAccessError('invalid-psbt');
  }
  let configs: ReturnType<ReturnType<typeof getAssumedZeroIndexSigningConfig>['forAccountIndex']>;
  try {
    configs = getAssumedZeroIndexSigningConfig({
      psbt,
      network: args.network,
      indexesToSign: inputIndexes,
    }).forAccountIndex(args.accountIndex);
  } catch {
    // The helper names no address type but native segwit and taproot, and no
    // index outside the PSBT.
    throw new KeyAccessError('unsupported-input');
  }

  for (const { index, derivationPath } of configs) {
    const input = tx.getInput(index);
    let paymentType: string;
    try {
      paymentType = getInputPaymentType(input, args.network);
    } catch {
      throw new KeyAccessError('unsupported-input');
    }
    if (paymentType !== 'p2wpkh' && paymentType !== 'p2tr') {
      throw new KeyAccessError('unsupported-input');
    }
    const key = deriveLevels(
      paymentType === 'p2wpkh' ? args.segwitAccount : args.taprootAccount,
      `${extractChangeIndexFromPath(derivationPath)}/${extractAddressIndexFromPath(derivationPath)}`,
      args.keep
    );
    if (!key.privateKey) throw new KeyAccessError('sign-failed');

    // A key-path taproot input built by someone else (a buyer's bid) can
    // lack the internal key; the signer cannot sign it without one. Add the
    // account's own, as the popup's `useAddTapInternalKeysIfMissing` does.
    if (paymentType === 'p2tr' && !input.tapInternalKey && !input.tapLeafScript) {
      tx.updateInput(index, {
        tapInternalKey: getTaprootPaymentFromAddressIndex(key, args.network).tapInternalKey,
      });
    }
    try {
      tx.signIdx(key.privateKey, index, defaultAllowedSighashTypes);
    } catch {
      // Not this account's input, a sighash outside the allowed list, or an
      // input already final: the input is not signed, and nothing else is.
      throw new KeyAccessError('sign-failed');
    }
  }
  return tx;
}
