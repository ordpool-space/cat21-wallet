import { type Page, expect } from '@playwright/test';

import { changeStoredState, runningNetworks } from './stored-state';

/** Stores a network in the wallet's list, as a wallet that has a network of its own keeps it. */
export async function addNetwork(
  page: Page,
  extensionId: string,
  network: { id: string; [field: string]: unknown }
) {
  await changeStoredState(page, extensionId, stored => {
    const { ids = [], entities = {} } = stored.networks ?? {};
    return {
      ...stored,
      networks: {
        ...stored.networks,
        ids: [...ids, network.id],
        entities: { ...entities, [network.id]: network },
      },
    };
  });
  const { ids } = await runningNetworks(page);
  expect(ids, 'The wallet has to know the network the test added').toContain(network.id);
}
