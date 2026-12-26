import { Network } from 'ordpool-sdk/core';

import type { BitcoinNetworkModes } from '@leather.io/models';
import { getCat21OrdBasePath, getOrdpoolOrdBasePath } from '@leather.io/services';

import type { ContentIndexEndpoints } from './plain-send-coins.types';

/**
 * Whether a regtest scan counts rare palindrome sats, set at build time
 * (`CAT21_REGTEST_RARE_PALINDROMES`, 'off' unless the build says 'on').
 * Regtest sat numbers are short, so palindromes sit close together there; the
 * regtest lanes run with the check off to keep clean coins, and a build that
 * sets it 'on' counts them. CI lanes build with it off; the unit specs cover
 * 'on'. Mainnet ignores it: there the check is always on.
 */
const regtestRarePalindromes: 'on' | 'off' =
  process.env.CAT21_REGTEST_RARE_PALINDROMES === 'on' ? 'on' : 'off';

/**
 * The content indexes per network, the one place they are configured, with
 * the network the scan runs for (`contentScan`). The SDK refuses an answer
 * whose address is not on that network, so a scan set for the wrong network
 * fails and never reads a coin as clean. A network with an entry gets the coin
 * scan and fails closed on a coin the scan cannot vouch for; a network with
 * `null` has its coins spent unchecked, with a notice. Giving testnet or
 * signet an index is setting its entry here.
 *
 * Regtest reads the same hosts; the e2e harness serves its local ord and
 * cat21-ord under them (`tests/specs/cat21-chain/regtest-harness.ts`).
 */
export function contentIndexEndpoints(
  network: BitcoinNetworkModes,
  regtestPalindromes: 'on' | 'off' = regtestRarePalindromes
): ContentIndexEndpoints | null {
  const hosts = { ordApiUrl: getOrdpoolOrdBasePath(), cat21OrdApiUrl: getCat21OrdBasePath() };
  const configured: Record<BitcoinNetworkModes, ContentIndexEndpoints | null> = {
    mainnet: { ...hosts, contentScan: { network: Network.Mainnet } },
    regtest: {
      ...hosts,
      contentScan: { network: Network.Regtest, rarePalindromes: regtestPalindromes },
    },
    testnet: null,
    signet: null,
  };
  return configured[network];
}
