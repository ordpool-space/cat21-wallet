/* HACK -- Cat21: Stacks off in cat21-wallet; used only by the Stacks restore
   checks that are commented out below.
import { AddressVersion } from '@stacks/transactions';
*/
// HACK -- Cat21: see lastAccountIndexIn.
import z from 'zod';

import {
  deriveRootKeychainFromMnemonicSync,
  getMnemonicRootKeyFingerprint,
} from '@leather.io/crypto';
/* HACK -- Cat21: Stacks off in cat21-wallet. Upstream:
import {
  type BitcoinClient,
  type BnsV2Client,
  BnsV2QueryPrefixes,
  type StacksClient,
  fetchNamesForAddress,
} from '@leather.io/query';
*/
import { type BitcoinClient, type BnsV2Client, type StacksClient } from '@leather.io/query';
// HACK -- Cat21: see setWalletEncryptionPassword.
import { resetWallet } from '@leather.io/state';
import { fingerprintMigration, userAddsWallet, userRemovesWallet } from '@leather.io/state/wallet';

import { decryptMnemonic, encryptMnemonic } from '@shared/crypto/mnemonic-encryption';
// HACK -- Cat21: see unlockWalletAction.
import { SecretKeyNotOpenedError } from '@shared/crypto/secret-key-not-opened';
import { logger } from '@shared/logger';
// HACK -- Cat21: see setWalletEncryptionPassword.
import { removeAppendedLists } from '@shared/storage/appended-lists';
import { goesWithWallet, removeLeftOver } from '@shared/storage/goes-with-wallet';
import { storedPartOf } from '@shared/storage/redux-persist';
import {
  StoredWalletError,
  createStoredWallet,
  lookAtStoredWallet,
  ownWalletId,
  replaceStoredWallet,
} from '@shared/storage/wallet-of-window';
import { assumedZeroFingerprint } from '@shared/utils';
import { identifyUser } from '@shared/utils/analytics';

import { recurseAccountsForActivity } from '@app/common/account-restoration/account-restore';
// HACK -- Cat21: see setWalletEncryptionPassword.
import { askToEndWalletUse } from '@app/common/ask-worker';
import { isMade } from '@app/common/backed-up-key';
/* HACK -- Cat21: Stacks off in cat21-wallet, and the BNS restore check with it. */
import { queryClient } from '@app/common/persistence';
import { forgetPhraseToRestore, phraseToRestore } from '@app/common/phrase-to-restore';
import { runAndGoOn } from '@app/common/run-and-go-on';
import { matchLocalStorageToWallet, partiallyClearLocalStorage } from '@app/common/store-utils';
import { AppThunk, stateAfter } from '@app/store';
import { initalizeWalletSession } from '@app/store/session-restore';

import {
  getNativeSegwitMainnetAddress,
  getNativeSegwitMainnetAddressFromMnemonic,
} from '../accounts/blockchain/bitcoin/native-segwit-account.hooks';
import {
  getTaprootMainnetAddress,
  getTaprootMainnetAddressFromMnemonic,
} from '../accounts/blockchain/bitcoin/taproot-account.hooks';
/* HACK -- Cat21: Stacks off in cat21-wallet; used only by the Stacks restore checks.
import { getStacksAddressByIndex } from '../accounts/blockchain/stacks/stacks-keychain';
*/
import { stxChainSlice } from '../chains/stx-chain.slice';
import { selectActiveWalletKey } from '../in-memory-key/in-memory-key.selectors';
import { inMemoryKeySlice } from '../in-memory-key/in-memory-key.slice';
import { isOwnStateStored } from '../utils/own-state-stored';
import { selectWalletEntities } from '../wallets/wallet.selectors';
import { selectSoftwareKeys, selectWalletSalt } from './software-key.selectors';
import { keySlice } from './software-key.slice';

/** HACK -- Cat21: the index of the last account of a stored wallet; null when it names none. */
function lastAccountIndexIn(root: unknown, fingerprint: string) {
  const chain = z.object({ highestAccountIndex: z.number().int().nonnegative() });
  const wallet = z.object({ chains: z.object({ stx: z.object({ [fingerprint]: chain }) }) });
  return wallet.safeParse(root).data?.chains.stx[fingerprint].highestAccountIndex ?? null;
}

/** HACK -- Cat21: the Secret Key a page shows to the person who sets its password. */
export interface ShownSecretKey {
  secretKey: string;
  isShown(): boolean;
}

function setWalletEncryptionPassword(args: {
  password: string;
  stxClient: StacksClient;
  btcClient: BitcoinClient;
  bnsV2Client: BnsV2Client;
  /** HACK -- Cat21: only this one is stored, and only while the page shows it. */
  shown: ShownSecretKey;
  /** HACK -- Cat21: what takes the place of the stored wallet; without it none may be stored. */
  restored: ReturnType<typeof phraseToRestore>;
}): AppThunk<Promise<void>> {
  /* HACK -- Cat21: Stacks off in cat21-wallet; the Stacks clients stay in the
     signature for the callers and are not used. Upstream:
  const { password, stxClient, btcClient, bnsV2Client } = args;
  */
  const { password, btcClient, shown, restored } = args;

  return async (dispatch, getState) => {
    /* HACK -- Cat21: see `shown`. Upstream:
    const secretKey = selectActiveWalletKey(getState());
    */
    const { secretKey } = shown;

    if (!secretKey) throw new Error('Cannot generate wallet without first having generated a key');

    const fingerprint = getMnemonicRootKeyFingerprint(secretKey);

    const { encryptedSecretKey, encryptionKey, salt } = await encryptMnemonic({
      secretKey,
      password,
    });

    /* HACK -- Cat21: the wallet is stored first, whole and in one step, and only then shown
       and unlocked. A refusal leaves everything as it is. Upstream:
    await initalizeWalletSession(encryptionKey);
    */
    const isSameWallet = restored?.isSameWallet ?? false;
    // The same wallet keeps its accounts as they are stored, whatever this window knows of them.
    const lastAccountIndex = isSameWallet
      ? lastAccountIndexIn((await lookAtStoredWallet()).root, fingerprint)
      : null;
    const actions = [
      ...(isSameWallet ? [] : [resetWallet()]),
      inMemoryKeySlice.actions.generateWalletKey(secretKey),
      ...(isSameWallet
        ? []
        : [
            // Multi-wallet structure
            userAddsWallet({
              wallet: { createdOn: new Date().toISOString(), fingerprint, type: 'software' },
              accountKeychains: [],
            }),
          ]),
      // Single wallet key slice structure
      keySlice.actions.createSoftwareWalletComplete({
        salt,
        key: { type: 'software', id: fingerprint, encryptedSecretKey },
      }),
      ...(lastAccountIndex === null
        ? []
        : [
            stxChainSlice.actions.restoreAccountIndex({
              fingerprint,
              accountIndex: lastAccountIndex,
            }),
          ]),
      // Only a Secret Key this window made itself surely has no accounts from before.
      ...(restored === null && isMade(secretKey)
        ? []
        : [stxChainSlice.actions.openAccountSearch(fingerprint)]),
    ];
    const root = storedPartOf(stateAfter(getState(), actions));
    /** From here on the wallet is stored, also when the person leaves the page. */
    function beforeWrite() {
      const now = phraseToRestore()?.secretKey ?? selectActiveWalletKey(getState());
      if (!shown.isShown() || now !== secretKey) throw new StoredWalletError('changed');
    }
    if (restored === null) {
      // The removal of an earlier wallet can have left its payments behind, and the same words
      // would take them for their own.
      await removeLeftOver();
      await createStoredWallet(root, beforeWrite, goesWithWallet.fresh);
    } else {
      // Nothing of the stored wallet ends for a page that is left already.
      beforeWrite();
      if (!isSameWallet) await askToEndWalletUse(restored.replacedId);
      await replaceStoredWallet(root, {
        replacedId: restored.replacedId,
        other: isSameWallet ? null : goesWithWallet,
        beforeWrite,
      });
      // A payment the other wallet noted while it was replaced.
      if (!isSameWallet) await removeLeftOver();
    }
    // The search that begins below is the one of this window.
    mayBeginAccountSearch();
    // The wallet is stored. Whoever called reads a rejection as "not stored", so nothing
    // from here on rejects.
    if (!isSameWallet) {
      void runAndGoOn('local storage', partiallyClearLocalStorage);
      void runAndGoOn('queries', () => queryClient.clear());
      // For a line of the other wallet that was on its way.
      void runAndGoOn('lists', removeAppendedLists);
    }
    void runAndGoOn('local storage', matchLocalStorageToWallet);
    actions.forEach(action => void runAndGoOn('state', () => dispatch(action)));
    forgetPhraseToRestore();
    try {
      await initalizeWalletSession(encryptionKey);
    } catch (error) {
      // The wallet is stored, and its password opens it.
      logger.error('The new wallet was not unlocked', { error: errorName(error) });
      void runAndGoOn('lock', () => dispatch(inMemoryKeySlice.actions.lockWallet()));
      return;
    }

    // HACK -- Cat21: upstream searches here.
    void searchForAccounts({
      fingerprint,
      btcClient,
      addressesOf: () => ({
        nativeSegwitAddressOf: getNativeSegwitMainnetAddressFromMnemonic(secretKey),
        taprootAddressOf: getTaprootMainnetAddressFromMnemonic(secretKey),
      }),
    })(dispatch, getState, undefined);

    /* HACK -- Cat21: dispatched above. Upstream:
    // Multi-wallet structure
    dispatch(
      userAddsWallet({
        wallet: {
          createdOn: new Date().toISOString(),
          fingerprint: getMnemonicRootKeyFingerprint(secretKey),
          type: 'software',
        },
        accountKeychains: [],
      })
    );

    // Single wallet key slice structure
    dispatch(
      keySlice.actions.createSoftwareWalletComplete({
        salt,
        key: {
          type: 'software',
          id: getMnemonicRootKeyFingerprint(secretKey),
          encryptedSecretKey,
        },
      })
    );
    */
  };
}

interface AccountSearch {
  fingerprint: string;
  /** Asked for mainnet addresses, so it is the one of our server. */
  btcClient: BitcoinClient;
  addressesOf(): {
    nativeSegwitAddressOf: ReturnType<typeof getNativeSegwitMainnetAddress>;
    taprootAddressOf: ReturnType<typeof getTaprootMainnetAddress>;
  };
}

/**
 * HACK -- Cat21: finds the accounts of the window's own wallet that were used before. It only adds
 * accounts, and gives none to another wallet. `isSearchOpen` goes once they are stored.
 */
export function searchForAccounts(search: AccountSearch): AppThunk {
  const { fingerprint, btcClient, addressesOf } = search;
  const walletId = ownWalletId();
  function assertStillOwn() {
    if (!walletId || ownWalletId() !== walletId) throw new StoredWalletError('changed');
  }

  return (dispatch, getState) => {
    //
    // Recursive account activity lookup functions
    // -------------------------------------------
    /* HACK -- Cat21: Stacks off in cat21-wallet. The restore lookup asks only
       Bitcoin, the history of an account's two addresses (see
       doesBitcoinAddressHaveHistory); the two Stacks checks below
       (Hiro STX balance, BNS v2 names) are not called, so how many accounts
       are restored depends on Bitcoin alone.
    async function doesStacksAddressHaveBalance(address: string) {
      const controller = new AbortController();
      const resp = await stxClient.getStxAddressBalance(address, controller.signal);
      return Number(resp.balance) > 0;
    }

    async function doesStacksAddressHaveBnsName(address: string) {
      const controller = new AbortController();
      const resp = await fetchNamesForAddress({
        client: bnsV2Client,
        address: address,
        network: 'mainnet',
        signal: controller.signal,
      });
      queryClient.setQueryData([BnsV2QueryPrefixes.GetBnsNamesByAddress, address], resp);
      return resp.names.length > 0;
    }
    */

    /* HACK -- Cat21: an account counts as used when its native-segwit OR its
       Taproot address has ever had a transaction (confirmed or in the
       mempool), BIP44's gap rule, so an account whose coins moved on, or that
       only ever held cats and inscriptions on Taproot, is restored. Upstream
       asked the native-segwit address for current UTXOs:
    async function doesBitcoinAddressHaveBalance(address: string) {
      const resp = await btcClient.addressApi.getUtxosByAddress(address);
      return resp.length > 0;
    }
    */
    async function doesBitcoinAddressHaveHistory(address: string | undefined) {
      if (!address) throw new Error('Restore lookup: an account address could not be derived');
      assertStillOwn();
      return (await btcClient.addressApi.getAddressTransactionCount(address)) > 0;
    }

    // Performs a recursive check for account activity. When activity is found
    // at a higher index than what is found on Gaia (long-term wallet users), we
    // update the highest known account index that the wallet generates. This
    // action is performed outside this Promise's execution, as it may be slow,
    // and the user shouldn't have to wait before being directed to homepage.
    logger.info('Initiating recursive account activity lookup');
    try {
      const start = performance.now();
      // HACK -- Cat21: here, since a wallet that is stored stays so when they fail.
      const { nativeSegwitAddressOf, taprootAddressOf } = addressesOf();

      void recurseAccountsForActivity({
        async doesAddressHaveActivityFn(index) {
          /* HACK -- Cat21: Stacks off in cat21-wallet (see the lookup functions above).
          const stxAddress = getStacksAddressByIndex(
            secretKey,
            AddressVersion.MainnetSingleSig
          )(index);
          const hasStxBalance = await doesStacksAddressHaveBalance(stxAddress);
          const hasNames = await doesStacksAddressHaveBnsName(stxAddress);
          */

          /* HACK -- Cat21: both addresses' history (see the lookup functions above). Upstream:
          const btcAddress = getNativeSegwitMainnetAddressFromMnemonic(secretKey)(index);
          const hasBtcBalance = await doesBitcoinAddressHaveBalance(btcAddress.address!);
          */
          const [hasNativeSegwitHistory, hasTaprootHistory] = await Promise.all([
            doesBitcoinAddressHaveHistory(nativeSegwitAddressOf(index).address),
            doesBitcoinAddressHaveHistory(taprootAddressOf(index).address),
          ]);
          /* HACK -- Cat21: Stacks off in cat21-wallet. Upstream:
          return hasStxBalance || hasNames || hasBtcBalance;
          */
          return hasNativeSegwitHistory || hasTaprootHistory;
        },
      })
        /* HACK -- Cat21: see `known`. Upstream:
        .then(recursiveActivityIndex => {
        */
        .then(async recursiveActivityIndex => {
          // HACK -- Cat21: the accounts there are stay, also those another window made meanwhile.
          const { root } = await lookAtStoredWallet();
          assertStillOwn();
          const known = Math.max(
            getState().chains.stx[fingerprint]?.highestAccountIndex ?? 0,
            lastAccountIndexIn(root, fingerprint) ?? 0
          );
          dispatch(
            stxChainSlice.actions.restoreAccountIndex({
              fingerprint,
              // HACK -- Cat21: see `known`. Upstream: accountIndex: recursiveActivityIndex,
              accountIndex: Math.max(known, recursiveActivityIndex),
            })
          );
          const end = performance.now();
          logger.info('Found account activity at higher index', {
            recursiveActivityIndex,
            time: (end - start) / 1000 + ' seconds',
          });
          // HACK -- Cat21: accounts that are not stored are searched for again.
          if (!(await isOwnStateStored())) return;
          assertStillOwn();
          dispatch(stxChainSlice.actions.endAccountSearch(fingerprint));
        })
        /* HACK -- Cat21: one failed probe rejects the whole lookup and no
           account above the first is restored; say so instead of leaving an
           unhandled rejection. */
        .catch((error: unknown) => {
          logger.error('Recursive account activity lookup failed', { error: String(error) });
        });
    } catch {
      // Errors during account restore are non-critical and can fail silently
    }
  };
}

/** The wallet whose accounts this window has searched for, or is about to. */
let searchedId: string | null = null;

/** HACK -- Cat21: once in a window for each wallet, also when the search does not end. */
export function mayBeginAccountSearch() {
  const walletId = ownWalletId();
  if (!walletId || searchedId === walletId) return false;
  searchedId = walletId;
  return true;
}

/** Not the text of the error: it can name what it failed on. */
function errorName(error: unknown) {
  return error instanceof Error ? error.name : typeof error;
}

function unlockWalletAction(password: string): AppThunk {
  return async (dispatch, getState) => {
    const state = getState();
    const salt = selectWalletSalt(state);
    const softwareKeys = selectSoftwareKeys(state);
    // HACK -- Cat21: with nothing to open, no password is checked.
    if (softwareKeys.length === 0) throw new SecretKeyNotOpenedError('no-stored-key');

    const decryptedResults = await Promise.all(
      softwareKeys.map(key =>
        decryptMnemonic({
          password,
          encryptedSecretKey: key.encryptedSecretKey,
          salt,
        })
      )
    );

    function requiresFingerprintMigration() {
      return softwareKeys.length === 1 && softwareKeys[0].id === assumedZeroFingerprint;
    }

    if (requiresFingerprintMigration()) {
      const { fingerprint } = decryptedResults[0];

      dispatch(fingerprintMigration(fingerprint));

      const walletEntities = selectWalletEntities(state);
      const oldWallet = walletEntities[assumedZeroFingerprint];

      if (oldWallet) {
        dispatch(userRemovesWallet({ fingerprint: assumedZeroFingerprint }));
        dispatch(
          userAddsWallet({
            wallet: { ...oldWallet, fingerprint },
            accountKeychains: [],
          })
        );
      }
    }

    await initalizeWalletSession(decryptedResults[0].encryptionKey);

    dispatch(inMemoryKeySlice.actions.setWalletKeys(decryptedResults));

    const firstDecryptedResult = decryptedResults[0];

    if (firstDecryptedResult) {
      const rootKey = deriveRootKeychainFromMnemonicSync(firstDecryptedResult.secretKey);
      if (!rootKey.publicKey) throw new Error('Could not derive root key from mnemonic');
      void identifyUser(rootKey.publicKey);
    }
  };
}

export const keyActions = { ...keySlice.actions, setWalletEncryptionPassword, unlockWalletAction };
