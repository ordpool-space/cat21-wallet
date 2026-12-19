import { useMemo } from 'react';

import { deriveBitcoinPayerFromAccount } from '@leather.io/bitcoin';
import type { AccountId } from '@leather.io/models';
import { createAccountAddresses } from '@leather.io/utils';

import { useBitcoinAccountXpubs } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';
import { useNativeSegwitAccount } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useTaprootAccount } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';
/* HACK -- Cat21: Stacks off in cat21-wallet (see the account addresses below).
import { useStacksAccount } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';
*/
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

export function useAccountAddresses(accountId: AccountId) {
  const accountXpubs = useBitcoinAccountXpubs(accountId);
  /* HACK -- Cat21: Stacks off in cat21-wallet (see the account addresses below).
  const stxAccount = useStacksAccount(accountId);
  */
  const nativeSegwitAccount = useNativeSegwitAccount(accountId);
  const taprootAccount = useTaprootAccount(accountId);
  const network = useCurrentNetwork();

  return useMemo(() => {
    /* HACK -- Cat21: Stacks off in cat21-wallet. No Stacks address goes into
       the account addresses, so every service keyed on them (balances,
       activity, collectibles, BNS) skips its Stacks half and sends nothing to
       Hiro, BNS v2 or Gamma. Upstream:
    const baseAddresses = createAccountAddresses(accountId, accountXpubs, stxAccount?.address);
    */
    const baseAddresses = createAccountAddresses(accountId, accountXpubs);

    if (!baseAddresses.bitcoin) return baseAddresses;

    const nativeSegwitAddress = nativeSegwitAccount
      ? deriveBitcoinPayerFromAccount(
          nativeSegwitAccount.descriptor,
          network.chain.bitcoin.mode
        )({ change: 0, addressIndex: 0 }).address
      : '';

    const taprootAddress = taprootAccount
      ? deriveBitcoinPayerFromAccount(
          taprootAccount.descriptor,
          network.chain.bitcoin.mode
        )({ change: 0, addressIndex: 0 }).address
      : '';

    return {
      ...baseAddresses,
      bitcoin: {
        ...baseAddresses.bitcoin,
        zeroIndexNativeSegwitPayerAddress: nativeSegwitAddress,
        zeroIndexTaprootPayerAddress: taprootAddress,
      },
    };
    /* HACK -- Cat21: Stacks off in cat21-wallet, `stxAccount` is not a dependency. Upstream:
  }, [accountXpubs, stxAccount, accountId, nativeSegwitAccount, taprootAccount, network]);
    */
  }, [accountXpubs, accountId, nativeSegwitAccount, taprootAccount, network]);
}
