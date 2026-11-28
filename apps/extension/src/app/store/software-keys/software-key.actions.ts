/* HACK -- Cat21: Stacks off in cat21-wallet; used only by the Stacks restore
   checks that are commented out below.
import { AddressVersion } from '@stacks/transactions';
*/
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
import { fingerprintMigration, userAddsWallet, userRemovesWallet } from '@leather.io/state/wallet';

import { decryptMnemonic, encryptMnemonic } from '@shared/crypto/mnemonic-encryption';
import { logger } from '@shared/logger';
import { assumedZeroFingerprint } from '@shared/utils';
import { identifyUser } from '@shared/utils/analytics';

import { recurseAccountsForActivity } from '@app/common/account-restoration/account-restore';
/* HACK -- Cat21: Stacks off in cat21-wallet; used only by the BNS restore check.
import { queryClient } from '@app/common/persistence';
*/
import { AppThunk } from '@app/store';
import { initalizeWalletSession } from '@app/store/session-restore';

import { getNativeSegwitMainnetAddressFromMnemonic } from '../accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { getTaprootMainnetAddressFromMnemonic } from '../accounts/blockchain/bitcoin/taproot-account.hooks';
/* HACK -- Cat21: Stacks off in cat21-wallet; used only by the Stacks restore checks.
import { getStacksAddressByIndex } from '../accounts/blockchain/stacks/stacks-keychain';
*/
import { stxChainSlice } from '../chains/stx-chain.slice';
import { selectActiveWalletKey } from '../in-memory-key/in-memory-key.selectors';
import { inMemoryKeySlice } from '../in-memory-key/in-memory-key.slice';
import { selectWalletEntities } from '../wallets/wallet.selectors';
import { selectSoftwareKeys, selectWalletSalt } from './software-key.selectors';
import { keySlice } from './software-key.slice';

function setWalletEncryptionPassword(args: {
  password: string;
  stxClient: StacksClient;
  btcClient: BitcoinClient;
  bnsV2Client: BnsV2Client;
}): AppThunk {
  /* HACK -- Cat21: Stacks off in cat21-wallet; the Stacks clients stay in the
     signature for the callers and are not used. Upstream:
  const { password, stxClient, btcClient, bnsV2Client } = args;
  */
  const { password, btcClient } = args;

  return async (dispatch, getState) => {
    const secretKey = selectActiveWalletKey(getState());

    if (!secretKey) throw new Error('Cannot generate wallet without first having generated a key');

    const fingerprint = getMnemonicRootKeyFingerprint(secretKey);

    const { encryptedSecretKey, encryptionKey, salt } = await encryptMnemonic({
      secretKey,
      password,
    });

    await initalizeWalletSession(encryptionKey);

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
    const nativeSegwitAddressOf = getNativeSegwitMainnetAddressFromMnemonic(secretKey);
    const taprootAddressOf = getTaprootMainnetAddressFromMnemonic(secretKey);
    async function doesBitcoinAddressHaveHistory(address: string | undefined) {
      if (!address) throw new Error('Restore lookup: an account address could not be derived');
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
        .then(recursiveActivityIndex => {
          dispatch(
            stxChainSlice.actions.restoreAccountIndex({
              fingerprint,
              accountIndex: recursiveActivityIndex,
            })
          );
          const end = performance.now();
          logger.info('Found account activity at higher index', {
            recursiveActivityIndex,
            time: (end - start) / 1000 + ' seconds',
          });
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
  };
}

function unlockWalletAction(password: string): AppThunk {
  return async (dispatch, getState) => {
    const state = getState();
    const salt = selectWalletSalt(state);
    const softwareKeys = selectSoftwareKeys(state);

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
