import { z } from 'zod';

import { MEMPOOL_BASE_URL } from '@leather.io/constants';
import { type BitcoinNetwork, ORDPOOL_API_URL } from '@leather.io/models';

/* HACK -- Cat21: the bitcoin fee rates of the CAT-21 wallet, from the precise
   fee endpoint (`/v1/fees/precise`). On mainnet that is ordpool's own API, the
   source ordpool.space reads, so the wallet and the explorer offer the same
   rates. ordpool serves mainnet only, so testnet3, testnet4 and signet ask
   mempool.space's public test APIs, and a regtest network asks its own bitcoin
   API (the network configuration's `bitcoinUrl`), the only one that knows its
   mempool; one that does not serve the endpoint offers no rate. The precise answer keeps
   the fraction of every tier (0.2 sat/vB in a quiet mempool, down to the
   0.1 sat/vB minimum relay fee of Bitcoin Core v29.1+); `/v1/fees/recommended`
   rounds every tier up to a whole sat/vB with a floor of 1. The request
   carries no account data and no identifier. A failed request offers no rate;
   no other source stands in. */

const ordpoolPreciseFeesUrl = `${ORDPOOL_API_URL}/api/v1/fees/precise`;

/** The minimum relay fee of Bitcoin Core v29.1+ (`DEFAULT_MIN_RELAY_TX_FEE`, 100 sat/kvB); no node relays less. */
const minRelayFeeSatPerVbyte = 0.1;

const rate = z.number().finite().min(minRelayFeeSatPerVbyte);

const preciseFeesSchema = z
  .object({
    fastestFee: rate,
    halfHourFee: rate,
    hourFee: rate,
  })
  .passthrough();

const publicTestFeesUrls: Record<'testnet3' | 'testnet4' | 'signet', string> = {
  testnet3: `${MEMPOOL_BASE_URL}/testnet/api/v1/fees/precise`,
  testnet4: `${MEMPOOL_BASE_URL}/testnet4/api/v1/fees/precise`,
  signet: `${MEMPOOL_BASE_URL}/signet/api/v1/fees/precise`,
};

export interface PreciseFeeRates {
  high: { rate: number };
  standard: { rate: number };
  low: { rate: number };
}

export function preciseFeesUrl(network: BitcoinNetwork, bitcoinApiUrl: string): string {
  if (network === 'mainnet') return ordpoolPreciseFeesUrl;
  if (network === 'regtest') return `${bitcoinApiUrl}/v1/fees/precise`;
  return publicTestFeesUrls[network];
}

/**
 * The three tiers the wallet offers: fastest (next block) is high, half hour
 * is standard, hour is low. Every rate stays as the API sent it; the fee in
 * sats is rounded up where a transaction is built.
 */
export async function fetchPreciseFeeRates(
  url: string,
  signal?: AbortSignal
): Promise<PreciseFeeRates> {
  const response = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`fee rates: HTTP ${response.status}`);
  const { fastestFee, halfHourFee, hourFee } = preciseFeesSchema.parse(await response.json());
  return {
    high: { rate: fastestFee },
    standard: { rate: halfHourFee },
    low: { rate: hourFee },
  };
}
