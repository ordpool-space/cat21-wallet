import { useMemo } from 'react';
import { useSelector } from 'react-redux';

import { ChainId, STACKS_MAINNET, STACKS_TESTNET } from '@stacks/network';

import { HIRO_API_BASE_URL_NAKAMOTO_TESTNET } from '@leather.io/models';

import { selectAppRequestedNetworkId, useCurrentNetwork } from './networks.selectors';

/* HACK -- Cat21: no hook gives a network for Stacks transactions, and none changes the list. */

/** @knipignore -- HACK Cat21: pinned by networks.hooks.spec.ts */
export function getStacksNetworkFromChainId(chainId: number) {
  if (chainId === ChainId.Mainnet) return STACKS_MAINNET;
  return STACKS_TESTNET;
}

export function useCurrentNetworkState() {
  const currentNetwork = useCurrentNetwork();

  return useMemo(() => {
    const isTestnet = currentNetwork.chain.stacks.chainId !== ChainId.Mainnet;
    const isNakamotoTestnet =
      currentNetwork.chain.stacks.url === HIRO_API_BASE_URL_NAKAMOTO_TESTNET;
    return { ...currentNetwork, isTestnet, isNakamotoTestnet };
  }, [currentNetwork]);
}

export function useAppRequestedNetworkId() {
  return useSelector(selectAppRequestedNetworkId);
}
