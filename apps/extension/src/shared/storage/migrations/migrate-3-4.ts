import { WalletDefaultNetworkConfigurationIds } from '@leather.io/models';

/* HACK -- Cat21: a stored selection that names neither a network of the wallet
   nor one the person added leads to mainnet. The page and the service worker
   both read the stored selection, so it is put right in the store itself. The
   networks a person added stay as they are. */

const builtInNetworks: string[] = Object.values(WalletDefaultNetworkConfigurationIds);

interface StoredNetworks {
  networks?: { currentNetworkId?: unknown; entities?: Record<string, unknown> };
}

export function migrateToKnownNetwork<T extends StoredNetworks>(state: T): T {
  const { networks } = state;
  const id = networks?.currentNetworkId;
  if (id === undefined) return state;
  const isKnown =
    typeof id === 'string' &&
    (builtInNetworks.includes(id) || Object.hasOwn(networks?.entities ?? {}, id));
  if (isKnown) return state;
  return {
    ...state,
    networks: { ...networks, currentNetworkId: WalletDefaultNetworkConfigurationIds.mainnet },
  };
}
