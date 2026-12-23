import { useSelector } from 'react-redux';

import { createSelector } from '@reduxjs/toolkit';

import { type NetworkConfiguration, defaultCurrentNetwork } from '@leather.io/models';

import { initialSearchParams } from '@app/common/initial-search-params';
import { RootState } from '@app/store';

import { networksAdapter } from './networks.slice';
import { findMatchingNetworkKey, networksOfWallet } from './networks.utils';

function selectNetworksSlice(state: RootState) {
  return state.networks;
}

const networksSelectors = networksAdapter.getSelectors<RootState>(selectNetworksSlice);

/* HACK -- Cat21: the networks of the wallet win over an added one of the same id. Upstream:
const selectNetworks = createSelector(
  networksSelectors.selectEntities,
  state =>
    ({
      ...defaultNetworksKeyedById,
      ...transformNetworkStateToMultichainStucture(state),
    }) as Record<string, NetworkConfiguration>
);
*/
const selectNetworks = createSelector(networksSelectors.selectEntities, networksOfWallet);

const selectCurrentNetworkId = createSelector(selectNetworksSlice, state => state.currentNetworkId);

// HACK -- Cat21: read in this file only. Upstream: `export const`.
const selectAppRequestedNetworkId = createSelector(selectNetworks, networks => {
  // CoreAPI URL and networkChainId are from legacy Stacks transactions
  const coreApiUrl = initialSearchParams.get('coreApiUrl');
  const networkChainId = initialSearchParams.get('networkChainId');
  // `network` param is a more generic network selector that doesn't deal with
  // custom networks
  const network = initialSearchParams.get('network');
  if (network && networks[network]?.id) return networks[network]?.id;

  return findMatchingNetworkKey({ coreApiUrl, networkChainId, networks });
});

export const selectCurrentNetwork = createSelector(
  selectNetworks,
  selectCurrentNetworkId,
  selectAppRequestedNetworkId,
  (networks, currentNetworkId, appRequestedNetworkId) =>
    networks[appRequestedNetworkId || currentNetworkId] ?? defaultCurrentNetwork
);

/** @knipignore -- HACK Cat21: consumer file is knip-ignored, retain export for typecheck. */
export function useNetworks(): Record<string, NetworkConfiguration> {
  return useSelector(selectNetworks);
}

export function useCurrentNetworkId() {
  /* HACK -- Cat21: the id of the network the wallet is on, so the id and the
     configuration never name two networks. Upstream:
  const requestNetworkId = useAppRequestedNetworkId();
  const currentNetworkId = useSelector(selectCurrentNetworkId);
  return requestNetworkId ?? currentNetworkId;
  */
  return useSelector(selectCurrentNetwork).id;
}

export function useCurrentNetwork(): NetworkConfiguration {
  return useSelector(selectCurrentNetwork);
}
