import { useCallback } from 'react';
import { useStore } from 'react-redux';

import * as btc from '@scure/btc-signer';

import {
  ecdsaPublicKeyToSchnorr,
  getBtcSignerLibNetworkConfigByMode,
  inferPaymentTypeFromPath,
  initializeBitcoinAccountKeychainFromDescriptor,
} from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';
import { getAddressScanService } from '@leather.io/services';

import { deriveOwnAddresses } from '@app/features/dialogs/transaction-action-dialog/hooks/own-addresses';
import type { RootState } from '@app/store';
import { accountDescriptor } from '@app/store/accounts/blockchain/bitcoin/account-descriptor';
import { selectCurrentNetworkBitcoinAccountLookup } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { selectStacksChain } from '@app/store/chains/stx-chain.selectors';
import { selectBitcoinKeychains } from '@app/store/keychains/keychain.selectors';
import { selectCurrentAccount } from '@app/store/software-keys/software-key.selectors';
import { selectWalletEntities } from '@app/store/wallets/wallet.selectors';

import type { WalletAddresses } from '../psbt-signing.types';
import { useOwnPublicKeys } from './use-own-public-keys';
import { useSigningNetwork } from './use-signing-network';

const paymentTypes = ['p2wpkh', 'p2tr'] as const;

/** The account keys of every wallet in the store, a Ledger one's as they are kept there. */
function accountKeysOf(state: RootState, mode: BitcoinNetworkModes) {
  const keysOf = selectCurrentNetworkBitcoinAccountLookup(state);
  const current = selectCurrentAccount(state);
  const software = Object.values(selectWalletEntities(state)).flatMap(wallet => {
    if (wallet?.type !== 'software') return [];
    const { fingerprint } = wallet;
    const last = selectStacksChain(state)[fingerprint]?.highestAccountIndex ?? 0;
    return Array.from({ length: last + 1 }, (_, accountIndex) => ({ fingerprint, accountIndex }));
  });
  return [
    ...[...(current ? [current] : []), ...software].flatMap(({ accountIndex, fingerprint }) =>
      paymentTypes.flatMap(paymentType => {
        const account = keysOf(fingerprint)({ paymentType, accountIndex });
        return account ? [{ paymentType, keychain: account.keychain }] : [];
      })
    ),
    ...selectBitcoinKeychains(state).flatMap(({ descriptor }) => {
      const { keychain, keyOrigin } = initializeBitcoinAccountKeychainFromDescriptor(descriptor);
      const paymentType = inferPaymentTypeFromPath(keyOrigin);
      const isOfNetwork = keyOrigin.split('/')[2] === (mode === 'mainnet' ? "0'" : "1'");
      return isOfNetwork && (paymentType === 'p2wpkh' || paymentType === 'p2tr')
        ? [{ paymentType, keychain }]
        : [];
    }),
  ];
}

/**
 * Our addresses for the check of the finished signatures: worked out from the
 * keys in the store at the moment of the call, not taken from the dialog, and
 * without a request to a server. The dialog lists the accounts its own way
 * (`useWalletAddresses`), so an account missing in one of the two shows as a
 * difference. Both share `deriveOwnAddresses` for the addresses after the first.
 */
export function useCheckAddresses(): () => Promise<WalletAddresses> {
  const store = useStore<RootState>();
  const { segwit, taproot } = useOwnPublicKeys();
  const { mode } = useSigningNetwork();

  return useCallback(async () => {
    const network = getBtcSignerLibNetworkConfigByMode(mode);
    const accounts = accountKeysOf(store.getState(), mode);
    const own = await deriveOwnAddresses({
      descriptors: [
        ...new Set(
          accounts.map(({ paymentType, keychain }) => accountDescriptor(paymentType, keychain))
        ),
      ],
      network: mode,
      highestUsedIndices: descriptor => getAddressScanService().highestUsedIndices(descriptor),
    });
    const firstKeys = accounts.map(({ keychain }) => keychain.deriveChild(0).deriveChild(0));
    for (const publicKey of [segwit, taproot, ...firstKeys.map(key => key.publicKey)]) {
      if (!publicKey) throw new Error('The key of an account is not complete.');
      const payments = [
        btc.p2wpkh(publicKey, network),
        btc.p2sh(btc.p2wpkh(publicKey, network), network),
        btc.p2pkh(publicKey, network),
        btc.p2tr(ecdsaPublicKeyToSchnorr(publicKey), undefined, network),
      ];
      for (const { address } of payments) if (address) own.add(address);
    }
    const home = [
      btc.p2wpkh(segwit, network).address,
      btc.p2tr(ecdsaPublicKeyToSchnorr(taproot), undefined, network).address,
    ].flatMap(address => address ?? []);
    return { own, home };
  }, [mode, segwit, store, taproot]);
}
