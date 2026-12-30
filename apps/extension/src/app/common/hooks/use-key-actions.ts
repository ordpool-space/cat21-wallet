import { useMemo } from 'react';

import { generateMnemonic } from '@leather.io/crypto';
import type { AccountId } from '@leather.io/models';
import { resetWallet } from '@leather.io/state';

import { logger } from '@shared/logger';
import { InternalMethods } from '@shared/message-types';
import { sendMessage } from '@shared/messages';
// HACK -- Cat21: see signOut.
import { removeOwnWallet } from '@shared/storage/wallet-of-window';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: see signOut, generateWalletKey and setPassword.
import { askToRemoveWallet } from '@app/common/ask-worker';
import { keepMade } from '@app/common/backed-up-key';
import { queryClient } from '@app/common/persistence';
import { phraseToRestore } from '@app/common/phrase-to-restore';
import { runAndGoOn } from '@app/common/run-and-go-on';
import { matchLocalStorageToWallet, partiallyClearLocalStorage } from '@app/common/store-utils';
/* HACK -- Cat21: unlock and an account switch make the next address scan a
   full gap scan. */
import { forgetAddressScanFrontiers } from '@app/query/bitcoin/address-scan';
/* HACK -- Cat21: see `btcClient`. Upstream:
import { useBitcoinClient } from '@app/query/bitcoin/clients/bitcoin-client';
*/
import { mainnetBitcoinClient } from '@app/query/bitcoin/clients/mainnet-bitcoin-client';
import { useAppDispatch } from '@app/store';
import { useCurrentAccountId } from '@app/store/accounts/account';
/* HACK -- Cat21: see switchAccount. Upstream:
import { userSwitchesAccount } from '@app/store/active/active.slice';
*/
import { userChoosesAccount } from '@app/store/active/active.actions';
import { createNewAccount } from '@app/store/chains/stx-chain.actions';
import { useStacksClient } from '@app/store/common/api-clients.hooks';
import { inMemoryKeyActions } from '@app/store/in-memory-key/in-memory-key.actions';
import { clearWalletSession } from '@app/store/session-restore';
import { type ShownSecretKey, keyActions } from '@app/store/software-keys/software-key.actions';
import { useActiveSoftwareKey } from '@app/store/software-keys/software-key.selectors';
// HACK -- Cat21: see lockWallet.
import { dropUndeliveredOnLock } from '@background/messaging/undelivered-answers';

export function useKeyActions() {
  const dispatch = useAppDispatch();
  const activeSoftwareKey = useActiveSoftwareKey();
  const activeAccount = useCurrentAccountId();
  /* HACK -- Cat21: it is asked for mainnet addresses, also in a window on another network. Upstream:
  const btcClient = useBitcoinClient();
  */
  const btcClient = mainnetBitcoinClient;
  const stxClient = useStacksClient();

  return useMemo(
    () => ({
      /* HACK -- Cat21: with the Secret Key the page shows, and whether it still does. Upstream:
      setPassword(password: string) {
        return dispatch(
          keyActions.setWalletEncryptionPassword({ password, stxClient, btcClient, bnsV2Client })
        );
      },
      */
      setPassword(password: string, shown: ShownSecretKey) {
        return dispatch(
          keyActions.setWalletEncryptionPassword({
            password,
            stxClient,
            btcClient,
            shown,
            restored: phraseToRestore(),
          })
        );
      },

      generateWalletKey() {
        if (activeSoftwareKey) {
          logger.warn('Cannot generate new wallet when wallet already exists');
          return;
        }
        /* HACK -- Cat21: the wallet is made of this phrase alone, and no other window
           is told of a removal. Upstream:
        return dispatch(inMemoryKeyActions.generateWalletKey(generateMnemonic()));
        */
        dispatch(inMemoryKeyActions.forgetWalletKeys());
        const secretKey = generateMnemonic();
        keepMade(secretKey);
        return dispatch(inMemoryKeyActions.generateWalletKey(secretKey));
      },

      /* HACK -- Cat21: the password is checked, whatever becomes of the address scan. */
      unlockWallet(password: string) {
        void runAndGoOn('address scan', forgetAddressScanFrontiers);
        return dispatch(keyActions.unlockWalletAction(password));
      },

      switchAccount(accountId: AccountId) {
        forgetAddressScanFrontiers();
        void sendMessage({
          method: InternalMethods.AccountChanged,
          payload: accountId,
        });
        /* HACK -- Cat21: a choice is stored whatever another window stored. Upstream:
        return dispatch(userSwitchesAccount(accountId));
        */
        return dispatch(userChoosesAccount(accountId));
      },

      createNewAccount() {
        if (!activeAccount) throw new Error('No active account');
        return dispatch(createNewAccount(activeAccount.fingerprint));
      },

      async signOut() {
        /* HACK -- Cat21: the service worker removes the wallet this window was opened
           with, so it is gone also when the page closes right after. The page shows no
           wallet only once it is. Only the removal can fail the sign-out: what comes after
           it cannot bring the wallet back. Upstream:
        await clearWalletSession();
        dispatch(resetWallet());
        await clearChromeStorage();
        partiallyClearLocalStorage();
        analytics.track('sign_out');
        queryClient.clear();
        */
        await removeOwnWallet(askToRemoveWallet);
        void runAndGoOn('state', () => dispatch(resetWallet()));
        void runAndGoOn('local storage', partiallyClearLocalStorage);
        // The entries from here on belong to no wallet.
        void runAndGoOn('local storage', matchLocalStorageToWallet);
        void runAndGoOn('analytics', () => analytics.track('sign_out'));
        void runAndGoOn('queries', () => queryClient.clear());
      },

      async lockWallet({ afterLock }: { afterLock?(): void }) {
        await clearWalletSession();
        /* HACK -- Cat21: of the answers that wait for their site, only those
           that name a transaction stay. */
        await dropUndeliveredOnLock();
        dispatch(inMemoryKeyActions.lockWallet());
        afterLock?.();
        window.location.reload();
      },
    }),
    [activeAccount, btcClient, activeSoftwareKey, dispatch, stxClient]
  );
}
