import { type ConnectedSite, readConnectedSites } from '@shared/connected-sites';
import { getRootState } from '@shared/storage/get-root-state';
import { lookForWallet } from '@shared/storage/wallet-look';

/** The connection of a site to the stored wallet. One to another wallet is none. */
export async function connectionOf(origin: string | undefined): Promise<ConnectedSite | null> {
  const root = await getRootState();
  const site = (await readConnectedSites()).find(connected => connected.origin === origin);
  return site && lookForWallet(root, site.fingerprint) === 'stored' ? site : null;
}
