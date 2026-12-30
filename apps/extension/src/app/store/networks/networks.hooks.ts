import { useMemo } from 'react';
import { useSelector } from 'react-redux';

import { ChainId } from '@stacks/network';

import { selectAppRequestedNetworkId, useCurrentNetwork } from './networks.selectors';

/* HACK -- Cat21: no hook gives a network for Stacks transactions or names a test network of
   Stacks, and none changes the list. */

export function useCurrentNetworkState() {
  const currentNetwork = useCurrentNetwork();

  return useMemo(() => {
    const isTestnet = currentNetwork.chain.stacks.chainId !== ChainId.Mainnet;
    return { ...currentNetwork, isTestnet };
  }, [currentNetwork]);
}

export function useAppRequestedNetworkId() {
  return useSelector(selectAppRequestedNetworkId);
}
