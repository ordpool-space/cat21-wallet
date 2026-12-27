import { z } from 'zod';

import { logger } from '@shared/logger';

/** The entry of the local storage; only the service worker writes it (`connect-site.ts`). */
export const CONNECTED_SITES_KEY = 'cat21:connected-sites';

const connectedSites = z.array(
  z.object({
    origin: z.string(),
    /** The account whose addresses the site was given. */
    fingerprint: z.string(),
    accountIndex: z.number().int().nonnegative(),
    lastConnected: z.string().datetime(),
  })
);
export type ConnectedSite = z.infer<typeof connectedSites>[number];

/** The list as it is stored. One of another shape connects no site. It fails when the read does. */
export async function storedConnectedSites(): Promise<ConnectedSite[]> {
  const { [CONNECTED_SITES_KEY]: stored } = await chrome.storage.local.get(CONNECTED_SITES_KEY);
  const parsed = connectedSites.safeParse(stored ?? []);
  if (parsed.success) return parsed.data;
  logger.error('The stored list of connected sites has another shape');
  return [];
}

/** The same for whoever only reads it: a list that cannot be read connects no site either. */
export function readConnectedSites(): Promise<ConnectedSite[]> {
  return storedConnectedSites().catch(() => {
    logger.error('The connected sites could not be read');
    return [];
  });
}
