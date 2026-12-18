import type { BitcoinNetworkModes } from '@leather.io/models';
import { getCat21OrdBasePath, getOrdpoolOrdBasePath } from '@leather.io/services';

import type { ContentIndexEndpoints } from './plain-send-coins.types';

/**
 * The content indexes per network, the one place they are configured. A
 * network with an entry gets the coin scan and fails closed on a coin the scan
 * cannot vouch for; a network with `null` has its coins spent unchecked, with
 * a notice. Giving testnet or signet an index is setting its entry here.
 *
 * Regtest reads the same hosts; the e2e harness serves its local ord and
 * cat21-ord under them (`tests/specs/cat21-chain/regtest-harness.ts`).
 */
export function contentIndexEndpoints(network: BitcoinNetworkModes): ContentIndexEndpoints | null {
  const configured: Record<BitcoinNetworkModes, ContentIndexEndpoints | null> = {
    mainnet: { ordApiUrl: getOrdpoolOrdBasePath(), cat21OrdApiUrl: getCat21OrdBasePath() },
    regtest: { ordApiUrl: getOrdpoolOrdBasePath(), cat21OrdApiUrl: getCat21OrdBasePath() },
    testnet: null,
    signet: null,
  };
  return configured[network];
}
