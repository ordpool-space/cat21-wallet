import {
  type WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import type { SentOn } from '@shared/cat21/spent-outpoints';

/** A built-in network with its own server, as a try to send names it. */
export function onBuiltIn<T extends NetworkIds>(network: T): { network: T; sentOn: SentOn } {
  const { bitcoinUrl } = defaultNetworksKeyedById[network].chain.bitcoin;
  return { network, sentOn: { networkId: network, bitcoinUrl } };
}
