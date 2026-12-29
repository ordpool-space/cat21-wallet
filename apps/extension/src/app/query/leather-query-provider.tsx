import { type ReactNode, createContext, useContext, useMemo } from 'react';

import { ChainId } from '@stacks/network';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { NetworkConfiguration, NetworkModes } from '@leather.io/models';
import type { RemoteConfig } from '@leather.io/query';

/* HACK -- Cat21: every chain id other than mainnet counts as a test network. */

interface LeatherEnvironment {
  env: string;
  github: {
    org: string;
    repo: string;
    branchName?: string;
    localConfig?: RemoteConfig;
  };
}

const LeatherNetworkContext = createContext<NetworkConfiguration | null>(null);

const LeatherEnvironmentContext = createContext<LeatherEnvironment | null>(null);

export function useLeatherNetwork(): NetworkConfiguration {
  const leatherNetwork = useContext(LeatherNetworkContext);

  if (!leatherNetwork) {
    throw new Error('No LeatherNetwork set, use LeatherQueryProvider to set one');
  }

  return leatherNetwork;
}

interface NetworkState extends NetworkConfiguration {
  isTestnet: boolean;
  mode: NetworkModes;
}

/** @knipignore -- HACK Cat21: read only by the network form, which knip ignores. */
export function useCurrentNetworkState(): NetworkState {
  const currentNetwork = useLeatherNetwork();

  return useMemo(() => {
    const isTestnet = currentNetwork.chain.stacks.chainId !== ChainId.Mainnet;
    const mode = isTestnet ? 'testnet' : 'mainnet';
    return { ...currentNetwork, isTestnet, mode };
  }, [currentNetwork]);
}

interface LeatherQueryProviderArgs {
  client: QueryClient;
  network: NetworkConfiguration;
  children: ReactNode;
  environment: LeatherEnvironment;
}
export function LeatherQueryProvider({
  client,
  network,
  children,
  environment,
}: LeatherQueryProviderArgs) {
  return (
    <LeatherNetworkContext.Provider value={network}>
      <LeatherEnvironmentContext.Provider value={environment}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </LeatherEnvironmentContext.Provider>
    </LeatherNetworkContext.Provider>
  );
}
