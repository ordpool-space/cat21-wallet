import { useSelector } from 'react-redux';

import { getAddressScanService } from '@leather.io/services';

import { useCurrentAccountId } from '@app/store/accounts/account';
import { accountDescriptor } from '@app/store/accounts/blockchain/bitcoin/account-descriptor';
import { selectCurrentNetworkBitcoinAccountLookup } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { selectStacksChain } from '@app/store/chains/stx-chain.selectors';
import { useWalletAccountRefTree } from '@app/store/common/wallet-type.selectors';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { deriveOwnAddresses } from './own-addresses';

/**
 * Reads the addresses of every account the wallet has on the current network
 * (`deriveOwnAddresses`), or null when its accounts or one of their keys are
 * not known: the addresses are unknown then, not foreign. Waits for the first
 * scan of the current account and rejects when that scan fails.
 */
export function useReadOwnAddresses(): () => Promise<ReadonlySet<string> | null> {
  const wallets = useWalletAccountRefTree();
  const accountCounts = useSelector(selectStacksChain);
  const accountLookup = useSelector(selectCurrentNetworkBitcoinAccountLookup);
  const current = useCurrentAccountId();
  const { mode } = useCurrentNetwork().chain.bitcoin;

  return async function readOwnAddresses() {
    const descriptors: string[] = [];
    const ofCurrentAccount: string[] = [];
    for (const { fingerprint, type, accounts } of wallets) {
      // A software wallet's account count lives in this entry; without it the
      // list of accounts is a guess.
      if (type === 'software' && !accountCounts[fingerprint]) return null;
      for (const { accountIndex } of accounts) {
        const lookup = accountLookup(fingerprint);
        const payment = lookup({ paymentType: 'p2wpkh', accountIndex });
        const taproot = lookup({ paymentType: 'p2tr', accountIndex });
        if (!payment || !taproot) return null;
        const pair = [
          accountDescriptor('p2wpkh', payment.keychain),
          accountDescriptor('p2tr', taproot.keychain),
        ];
        descriptors.push(...pair);
        if (fingerprint === current.fingerprint && accountIndex === current.accountIndex) {
          ofCurrentAccount.push(...pair);
        }
      }
    }
    if (ofCurrentAccount.length === 0) return null;
    const scans = getAddressScanService();
    await Promise.all(ofCurrentAccount.map(descriptor => scans.readHighestUsedIndices(descriptor)));
    return deriveOwnAddresses({
      descriptors,
      network: mode,
      highestUsedIndices: descriptor => scans.highestUsedIndices(descriptor),
    });
  };
}
