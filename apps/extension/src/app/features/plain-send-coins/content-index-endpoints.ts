import { Network } from 'ordpool-sdk/core';

import { type BitcoinNetworkModes, serverFor } from '@leather.io/models';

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
 * The content indexes per network, from the wallet's table of servers, with
 * the network the scan runs for (`contentScan`). The SDK refuses an answer
 * whose address is not on that network, so a scan set for the wrong network
 * fails and never reads a coin as clean. A network with both indexes gets the
 * coin scan and fails closed on a coin the scan cannot vouch for; a network
 * without them is `null`: the content of its coins is unknown, and a plain send
 * spends them unchecked, with a notice.
 */
export function contentIndexEndpoints(
  network: BitcoinNetworkModes,
  regtestPalindromes: 'on' | 'off' = regtestRarePalindromes
): ContentIndexEndpoints | null {
  if (network === 'testnet' || network === 'signet') return null;
  const ordApiUrl = serverFor('ord', network);
  const cat21OrdApiUrl = serverFor('cat21-ord', network);
  if (ordApiUrl === null || cat21OrdApiUrl === null) return null;
  const indexes = { ordApiUrl, cat21OrdApiUrl };
  if (network === 'mainnet') return { ...indexes, contentScan: { network: Network.Mainnet } };
  return {
    ...indexes,
    contentScan: { network: Network.Regtest, rarePalindromes: regtestPalindromes },
  };
}
