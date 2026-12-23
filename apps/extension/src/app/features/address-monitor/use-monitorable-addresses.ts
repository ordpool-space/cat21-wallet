import { useMemo } from 'react';

import { type SupportedPaymentType, deriveBitcoinPayerFromAccount } from '@leather.io/bitcoin';
import { createNullArrayOfLength, isDefined } from '@leather.io/utils';

import { hasDollarValue } from '@shared/dollar-value';

import { useCurrentAccountId } from '@app/store/accounts/account';
import { useBitcoinAccountLookup } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { useStacksAccounts } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';
import { useCurrentNetwork, useCurrentNetworkId } from '@app/store/networks/networks.selectors';
import type { MonitoredAddress } from '@background/monitors/address-monitor';

const paymentTypes: SupportedPaymentType[] = ['p2wpkh', 'p2tr'];

export function useMonitorableAddresses() {
  const currentAccount = useCurrentAccountId();
  const currentNetworkId = useCurrentNetworkId();
  // HACK -- Cat21: the addresses and the API are the active network's.
  const currentNetwork = useCurrentNetwork();
  const bitcoinAccountLookup = useBitcoinAccountLookup();
  const stacksAccounts = useStacksAccounts();

  return useMemo(() => {
    if (!stacksAccounts || !currentNetworkId) return;

    const stacksAddresses = stacksAccounts.map(
      account =>
        ({
          accountIndex: account.index,
          address: account.address,
          chain: 'stacks',
          isCurrent: account.index === currentAccount.accountIndex,
          // HACK -- Cat21: the monitor tracks the address on this network's API.
          bitcoinUrl: currentNetwork.chain.bitcoin.bitcoinUrl,
          hasDollarValue: hasDollarValue(currentNetwork.chain.bitcoin.mode),
        }) satisfies MonitoredAddress
    );

    const btcAddresses = createNullArrayOfLength(stacksAccounts.length).flatMap((_, index) => {
      const getAccount = bitcoinAccountLookup(currentAccount.fingerprint);
      return paymentTypes
        .map(paymentType => {
          /* HACK -- Cat21: the active network, not always mainnet. Upstream:
          const account = getAccount({
            paymentType,
            network: 'mainnet',
            accountIndex: index,
          });
          */
          const account = getAccount({
            paymentType,
            network: currentNetwork.chain.bitcoin.mode,
            accountIndex: index,
          });
          if (!account) return undefined;
          /* HACK -- Cat21: the active network. Upstream:
          const payer = deriveBitcoinPayerFromAccount(
            account.descriptor,
            'mainnet'
          )({
          */
          const payer = deriveBitcoinPayerFromAccount(
            account.descriptor,
            currentNetwork.chain.bitcoin.mode
          )({
            change: 0,
            addressIndex: 0,
          });
          return {
            accountIndex: index,
            address: payer.address,
            chain: 'bitcoin',
            isCurrent: index === currentAccount.accountIndex,
            // HACK -- Cat21: the monitor tracks the address on this network's API.
            bitcoinUrl: currentNetwork.chain.bitcoin.bitcoinUrl,
            hasDollarValue: hasDollarValue(currentNetwork.chain.bitcoin.mode),
          } satisfies MonitoredAddress;
        })
        .filter(isDefined);
    });

    return (stacksAddresses.length === 0 && btcAddresses.length > 0) ||
      (btcAddresses.length === 0 && stacksAddresses.length > 0)
      ? undefined
      : [...stacksAddresses, ...btcAddresses];
    // HACK -- Cat21: currentNetwork added, the addresses and the API are its.
  }, [bitcoinAccountLookup, stacksAccounts, currentNetworkId, currentAccount, currentNetwork]);
}
