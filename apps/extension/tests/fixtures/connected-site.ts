import type { BrowserContext } from '@playwright/test';

import { CONNECTED_SITES_KEY } from '@shared/connected-sites';

/**
 * Connects a site to the first account of the stored wallet, as "Confirm" in the window of
 * `getAddresses` does. That window has tests of its own; this is for the ones of a request
 * which only a connected site can make.
 */
export async function connectSite(context: BrowserContext, siteUrl = 'http://localhost:3000') {
  const worker =
    context.serviceWorkers().find(found => found.url().startsWith('chrome-extension://')) ??
    (await context.waitForEvent('serviceworker'));
  await worker.evaluate(
    async ([key, origin]) => {
      const { 'persist:root': root } = await chrome.storage.local.get('persist:root');
      const [fingerprint] = root.wallets.ids;
      if (!fingerprint) throw new Error('No wallet is stored to connect a site to');
      const site = { origin, fingerprint, accountIndex: 0, lastConnected: new Date().toJSON() };
      await chrome.storage.local.set({ [key]: [site] });
    },
    [CONNECTED_SITES_KEY, new URL(siteUrl).origin]
  );
}
