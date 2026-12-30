import { type ReactNode, createContext, useContext } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { NetworkConfiguration } from '@leather.io/models';
import type { RemoteConfig } from '@leather.io/query';

/* HACK -- Cat21: who asks whether the network is a test network reads networks.hooks.ts. */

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
