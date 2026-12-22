import { useSelector } from 'react-redux';

import { getAddressScanService } from '@leather.io/services';

import { selectCurrentNetworkBitcoinAccountLookup } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { useWalletAccountRefTree } from '@app/store/common/wallet-type.selectors';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { deriveOwnAddresses } from './own-addresses';

/**
 * Reads the addresses of every account the wallet has on the current network
 * (`deriveOwnAddresses`), or null when an account has no stored key for one of
 * its two address types: its addresses are unknown then, not foreign.
 */
export function useReadOwnAddresses(): () => ReadonlySet<string> | null {
  const wallets = useWalletAccountRefTree();
  const accountLookup = useSelector(selectCurrentNetworkBitcoinAccountLookup);
  const { mode } = useCurrentNetwork().chain.bitcoin;

  return function readOwnAddresses() {
    const descriptors: string[] = [];
    for (const { fingerprint, accountIndex } of wallets.flatMap(({ accounts }) => accounts)) {
      const lookup = accountLookup(fingerprint);
      const payment = lookup({ paymentType: 'p2wpkh', accountIndex });
      const taproot = lookup({ paymentType: 'p2tr', accountIndex });
      if (!payment || !taproot) return null;
      descriptors.push(
        `wpkh(${payment.keychain.publicExtendedKey})`,
        `tr(${taproot.keychain.publicExtendedKey})`
      );
    }
    if (descriptors.length === 0) return null;
    return deriveOwnAddresses({
      descriptors,
      network: mode,
      highestUsedIndices: descriptor => getAddressScanService().highestUsedIndices(descriptor),
    });
  };
}
