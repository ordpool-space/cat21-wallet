import { ChainId } from '@stacks/network';

import {
  BITCOIN_API_BASE_URL_MAINNET,
  BITCOIN_API_BASE_URL_TESTNET4,
  type BitcoinNetwork,
  type NetworkConfiguration,
  bitcoinNetworkToNetworkMode,
  bitcoinNetworks,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import { PersistedNetworkConfiguration } from './networks.slice';

interface FindMatchingNetworkKeyArgs {
  coreApiUrl: string | null;
  networkChainId: string | null;
  networks: Record<string, NetworkConfiguration>;
}
export function findMatchingNetworkKey({
  coreApiUrl,
  networkChainId,
  networks,
}: FindMatchingNetworkKeyArgs) {
  if (!networks || (!coreApiUrl && !networkChainId)) return;

  const keys = Object.keys(networks);

  const exactUrlMatch = keys.find((key: string) => {
    const network = networks[key];
    return network.chain.stacks.url === coreApiUrl;
  });
  if (exactUrlMatch) return exactUrlMatch;

  const chainIdMatch = keys.find((key: string) => {
    const network = networks[key];
    return (
      network.chain.stacks.url === coreApiUrl ||
      network.chain.stacks.chainId === (Number(networkChainId) as ChainId)
    );
  });
  if (chainIdMatch) return chainIdMatch;

  return null;
}

function checkBitcoinNetworkProperties(
  network: PersistedNetworkConfiguration
): PersistedNetworkConfiguration {
  if (!network.bitcoinNetwork || !network.bitcoinUrl) {
    const bitcoinNetwork = network.chainId === ChainId.Mainnet ? 'mainnet' : 'testnet4';
    return {
      id: network.id,
      name: network.name,
      chainId: network.chainId,
      subnetChainId: network.subnetChainId,
      url: network.url,
      bitcoinNetwork,
      mode: bitcoinNetworkToNetworkMode(bitcoinNetwork),
      bitcoinUrl:
        network.chainId === ChainId.Mainnet
          ? BITCOIN_API_BASE_URL_MAINNET
          : BITCOIN_API_BASE_URL_TESTNET4,
    };
  } else {
    return network;
  }
}

function isValidBitcoinNetwork(network: string): network is BitcoinNetwork {
  return bitcoinNetworks.includes(network as BitcoinNetwork);
}

// HACK -- Cat21: read in this file only. Upstream: `export function`.
function transformNetworkStateToMultichainStucture(
  state: Record<string, PersistedNetworkConfiguration>
) {
  return Object.fromEntries(
    Object.entries(state)
      .map(([key, network]) => {
        if (!network) return ['', null];
        /* HACK -- Cat21: a network is known by the id it is stored under. Upstream takes `id`
           from the entry as well. */
        const { name, chainId, subnetChainId, url, bitcoinNetwork, bitcoinUrl } =
          checkBitcoinNetworkProperties(network);

        return [
          key,
          {
            id: key,
            name,
            chain: {
              stacks: {
                blockchain: 'stacks',
                url,
                chainId,
                subnetChainId,
              },
              bitcoin: {
                blockchain: 'bitcoin',
                bitcoinNetwork: isValidBitcoinNetwork(bitcoinNetwork) ? bitcoinNetwork : 'testnet4',
                mode: isValidBitcoinNetwork(bitcoinNetwork)
                  ? bitcoinNetworkToNetworkMode(bitcoinNetwork)
                  : 'testnet',
                bitcoinUrl: bitcoinUrl ?? BITCOIN_API_BASE_URL_TESTNET4,
              },
            },
          },
        ];
      })
      .filter(([_, value]) => value !== null)
  ) as Record<string, NetworkConfiguration>;
}

/* HACK -- Cat21: the page and the service worker read the networks here. */
/**
 * Every network of the wallet by its id: its own and those a person added. The
 * wallet's own win, so no entry of the store stands for one of them.
 */
export function networksOfWallet(
  added: Record<string, PersistedNetworkConfiguration>
): Record<string, NetworkConfiguration> {
  return {
    // First as well, so that they lead a list of the networks.
    ...defaultNetworksKeyedById,
    ...transformNetworkStateToMultichainStucture(added),
    ...defaultNetworksKeyedById,
  };
}
