import { z } from 'zod';

import {
  type DefaultNetworkConfigurations,
  WalletDefaultNetworkConfigurationIds,
} from '@leather.io/models';

type NonEmptyDefaultNetworkIdList = [
  DefaultNetworkConfigurations,
  ...DefaultNetworkConfigurations[],
];

export const defaultNetworkIdSchema = z.enum(
  Object.values(WalletDefaultNetworkConfigurationIds) as NonEmptyDefaultNetworkIdList
);

/* HACK -- Cat21: a request that names a network the wallet does not have is
   refused, whatever its method. It never runs on the network that is set.
   `sendTransfer` and `signMessage` check it with their own schemas. */
export function namesUnknownNetwork(network: string | undefined): boolean {
  return network !== undefined && !defaultNetworkIdSchema.safeParse(network).success;
}

/** What a site hears about a network name the wallet does not have. */
export const unknownNetworkMessage = `Unknown network. Known are: ${defaultNetworkIdSchema.options.join(', ')}.`;
