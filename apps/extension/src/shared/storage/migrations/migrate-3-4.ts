import { WalletDefaultNetworkConfigurationIds } from '@leather.io/models';

/* HACK -- Cat21: the ids of the wallet's own networks belong to them alone. A
   network a person added under such an id gets one of its own, and a selection
   follows it; its name, servers and mode stay. A selection that then names no
   network leads to mainnet. The page and the service worker both read the
   store, so it is put right in the store itself. */

const builtInNetworks: string[] = Object.values(WalletDefaultNetworkConfigurationIds);

interface StoredNetworks {
  networks?: { currentNetworkId?: unknown; ids?: unknown; entities?: Record<string, unknown> };
}

/** `testnet-added`, or with a number behind it where that id is taken. */
function freeId(id: string, taken: Record<string, unknown>): string {
  let free = `${id}-added`;
  for (let number = 2; Object.hasOwn(taken, free); number += 1) free = `${id}-added-${number}`;
  return free;
}

/** Whether an entry has the fields every added network has. One without them is no network. */
function isNetwork(entity: unknown): entity is object {
  return (
    typeof entity === 'object' &&
    entity !== null &&
    'id' in entity &&
    typeof entity.id === 'string' &&
    'name' in entity &&
    typeof entity.name === 'string' &&
    'url' in entity &&
    typeof entity.url === 'string' &&
    'chainId' in entity &&
    typeof entity.chainId === 'number'
  );
}

export function migrateToKnownNetwork<T extends StoredNetworks>(state: T): T {
  const { networks } = state;
  if (!networks) return state;

  const stored = networks.entities ?? {};
  const newIds = new Map(
    Object.entries(stored)
      .filter(([id, entity]) => builtInNetworks.includes(id) && isNetwork(entity))
      .map(([id]) => [id, freeId(id, stored)])
  );

  const selected = networks.currentNetworkId;
  const isKnown =
    selected === undefined ||
    (typeof selected === 'string' &&
      (builtInNetworks.includes(selected) ||
        (Object.hasOwn(stored, selected) && isNetwork(stored[selected]))));
  if (isKnown && newIds.size === 0) return state;

  function idAfter(id: unknown) {
    return (typeof id === 'string' && newIds.get(id)) || id;
  }
  const added = newIds.size > 0 && {
    ...(Array.isArray(networks.ids) && { ids: networks.ids.map(idAfter) }),
    entities: Object.fromEntries(
      Object.entries(stored).map(([id, entity]) => {
        const newId = newIds.get(id);
        return newId && isNetwork(entity) ? [newId, { ...entity, id: newId }] : [id, entity];
      })
    ),
  };
  return {
    ...state,
    networks: {
      ...networks,
      ...added,
      ...(selected !== undefined && {
        currentNetworkId: isKnown
          ? idAfter(selected)
          : WalletDefaultNetworkConfigurationIds.mainnet,
      }),
    },
  };
}
