import { useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';

import * as btc from '@scure/btc-signer';

import {
  deriveAddressIndexZeroFromAccount,
  ecdsaPublicKeyToSchnorr,
  getBtcSignerLibNetworkConfigByMode,
} from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';
import { getAddressScanService } from '@leather.io/services';

import { deriveOwnAddresses } from '@app/features/dialogs/transaction-action-dialog/hooks/own-addresses';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { accountDescriptor } from '@app/store/accounts/blockchain/bitcoin/account-descriptor';
import { selectCurrentNetworkBitcoinAccountLookup } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { useWalletAccountRefTree } from '@app/store/common/wallet-type.selectors';

import type { WalletAddresses } from '../psbt-signing.types';
import { useSigningNetwork } from './use-signing-network';

/** Every address form a single key has: P2WPKH, P2SH-P2WPKH, P2PKH and P2TR without scripts. */
function addressesOfKey(publicKey: Uint8Array, mode: BitcoinNetworkModes): string[] {
  const network = getBtcSignerLibNetworkConfigByMode(mode);
  const segwit = btc.p2wpkh(publicKey, network);
  return [
    segwit,
    btc.p2sh(segwit, network),
    btc.p2pkh(publicKey, network),
    btc.p2tr(ecdsaPublicKeyToSchnorr(publicKey), undefined, network),
  ].flatMap(({ address }) => address ?? []);
}

interface WalletAddressesRead extends WalletAddresses {
  isReading: boolean;
  /** Why the addresses are not known, or `null`. */
  failure: string | null;
}

const addressesFailed =
  'The addresses of this wallet could not be worked out, so nothing was signed.';

/**
 * The addresses of every account the wallet lists, worked out from its keys and
 * without a request to a server: the first payment and ordinals key in every
 * form, and the receive and change addresses of both kinds as far as
 * `deriveOwnAddresses` goes. Accounts of the seed that the wallet does not list
 * are missing, and so are addresses further out.
 */
export function useWalletAddresses(home: readonly string[]): WalletAddressesRead {
  const wallets = useWalletAccountRefTree();
  const current = useCurrentAccountId();
  const accountLookup = useSelector(selectCurrentNetworkBitcoinAccountLookup);
  const { mode } = useSigningNetwork();
  const [derived, setDerived] = useState<{ key: string; own: ReadonlySet<string> | null }>();

  const { descriptors, first } = useMemo(() => {
    const keychains = [current, ...wallets.flatMap(({ accounts }) => accounts)].flatMap(
      ({ fingerprint, accountIndex }) =>
        (['p2wpkh', 'p2tr'] as const).flatMap(paymentType => {
          const account = accountLookup(fingerprint)({ paymentType, accountIndex });
          return account ? [{ paymentType, keychain: account.keychain }] : [];
        })
    );
    return {
      descriptors: [
        ...new Set(
          keychains.map(({ paymentType, keychain }) => accountDescriptor(paymentType, keychain))
        ),
      ],
      first: keychains.flatMap(({ keychain }) => {
        const { publicKey } = deriveAddressIndexZeroFromAccount(keychain);
        return publicKey ? addressesOfKey(publicKey, mode) : [];
      }),
    };
  }, [accountLookup, current, mode, wallets]);

  const key = [mode, ...descriptors].join();
  useEffect(() => {
    let isWanted = true;
    function keep(own: ReadonlySet<string> | null) {
      if (isWanted) setDerived({ key, own });
    }
    void Promise.resolve()
      .then(() => {
        const scans = getAddressScanService();
        return deriveOwnAddresses({
          descriptors,
          network: mode,
          highestUsedIndices: descriptor => scans.highestUsedIndices(descriptor),
        });
      })
      .then(keep, () => keep(null));
    return () => {
      isWanted = false;
    };
    // `key` stands for the descriptors and the network.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const isReading = derived?.key !== key;
  const further = isReading ? null : derived.own;
  const own = useMemo(() => new Set([...first, ...(further ?? [])]), [first, further]);
  return {
    own,
    home,
    isReading,
    failure: !isReading && further === null ? addressesFailed : null,
  };
}
