import { useMemo } from 'react';

// import { useSelector } from 'react-redux';

import {
  ChainId,
  STACKS_MAINNET,
  STACKS_TESTNET,
  StacksNetwork,
  TransactionVersion,
} from '@stacks/network';

import {
  HIRO_API_BASE_URL_NAKAMOTO_TESTNET,
  bitcoinNetworkToNetworkMode,
} from '@leather.io/models';
import { whenStacksChainId } from '@leather.io/stacks';

import { useAppDispatch } from '@app/store';

import { networksActions } from './networks.actions';
import { useCurrentNetwork } from './networks.selectors';
import { PersistedNetworkConfiguration } from './networks.slice';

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

export function useCurrentStacksNetworkState(): StacksNetwork {
  const currentNetwork = useCurrentNetwork();

  return useMemo(
    () => ({
      ...getStacksNetworkFromChainId(currentNetwork.chain.stacks.chainId),
      transactionVersion: whenStacksChainId(currentNetwork.chain.stacks.chainId)({
        [ChainId.Mainnet]: TransactionVersion.Mainnet,
        [ChainId.Testnet]: TransactionVersion.Testnet,
      }),
      client: {
        baseUrl: currentNetwork.chain.stacks.url,
      },
      chainId: currentNetwork.chain.stacks.subnetChainId ?? currentNetwork.chain.stacks.chainId,
      bnsLookupUrl: currentNetwork.chain.stacks.url || '',
    }),
    [currentNetwork]
  );
}

/** @knipignore -- HACK Cat21: consumer file is knip-ignored, retain export for typecheck. */
export function useNetworksActions() {
  const dispatch = useAppDispatch();

  return useMemo(
    () => ({
      addNetwork({
        id,
        name,
        chainId,
        subnetChainId,
        url,
        bitcoinNetwork,
        bitcoinUrl,
      }: PersistedNetworkConfiguration) {
        dispatch(
          networksActions.addNetwork({
            id,
            name,
            chainId,
            subnetChainId,
            url,
            bitcoinNetwork,
            mode: bitcoinNetworkToNetworkMode(bitcoinNetwork),
            bitcoinUrl,
          })
        );
        dispatch(networksActions.changeNetwork(id));
        return;
      },
      changeNetwork(id: string) {
        return dispatch(networksActions.changeNetwork(id));
      },
      removeNetwork(id: string) {
        return dispatch(networksActions.removeNetwork(id));
      },
    }),
    [dispatch]
  );
}

/* HACK -- Cat21: `useCurrentNetworkId` reads the id of the current network. Upstream:
export function useAppRequestedNetworkId() {
  return useSelector(selectAppRequestedNetworkId);
}
*/
