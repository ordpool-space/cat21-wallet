import type { Page } from '@playwright/test';

/** Stores a network in the wallet's list and selects it, as its "Add network" page does. */
export async function addNetwork(
  page: Page,
  extensionId: string,
  network: { id: string; [field: string]: unknown }
) {
  await page.evaluate(async added => {
    const stored = await chrome.storage.local.get('persist:root');
    const root = stored['persist:root'];
    const { ids = [], entities = {} } = root.networks;
    root.networks = {
      ...root.networks,
      ids: [...ids, added.id],
      entities: { ...entities, [added.id]: added },
      currentNetworkId: added.id,
    };
    await chrome.storage.local.set({ 'persist:root': root });
  }, network);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
}
