import {
  CONNECTED_SITES_KEY,
  type ConnectedSite,
  storedConnectedSites,
} from '@shared/connected-sites';
import type { WorkerAnswer } from '@shared/messages';
import { whileWalletIs } from '@shared/storage/wallet-of-window';

import { answering } from './end-wallet';

/** Changes the list while the wallet `walletId` names is the stored one. */
function changeSites(
  walletId: string | null,
  change: (sites: ConnectedSite[]) => ConnectedSite[]
): Promise<WorkerAnswer> {
  return answering('The connected sites were not changed', () =>
    whileWalletIs(walletId, async () => {
      const sites = change(await storedConnectedSites());
      await chrome.storage.local.set({ [CONNECTED_SITES_KEY]: sites });
    })
  );
}

type NewConnection = Omit<ConnectedSite, 'lastConnected'>;

/** After "Confirm" in the window of `getAddresses`. A site has one entry, the newest. */
export function connectSite(walletId: string | null, { origin, ...account }: NewConnection) {
  return changeSites(walletId, sites => {
    const lastConnected = new Date().toISOString();
    return [{ origin, ...account, lastConnected }, ...sites.filter(site => site.origin !== origin)];
  });
}

/** "Disconnect" in the settings. It counts from the next request of the site on. */
export function disconnectSite(walletId: string | null, origin: string) {
  return changeSites(walletId, sites => sites.filter(site => site.origin !== origin));
}
