import { z } from 'zod';

import { type BitcoinNetwork, NoServerError, bitcoinApiUrl } from '@leather.io/models';

/* HACK -- Cat21: the bitcoin fee rates of the CAT-21 wallet, from the precise
   fee endpoint (`/v1/fees/precise`) of the network's bitcoin API. On mainnet
   that is ordpool's own API, the source ordpool.space reads, so the wallet and
   the explorer offer the same rates. A bitcoin API on this computer that the
   person entered answers for its own network, since only it knows its mempool;
   one that does not serve the endpoint offers no rate. The precise answer keeps
   the fraction of every tier (0.2 sat/vB in a quiet mempool, down to the
   0.1 sat/vB minimum relay fee of Bitcoin Core v29.1+); `/v1/fees/recommended`
   rounds every tier up to a whole sat/vB with a floor of 1. The request
   carries no account data and no identifier. A failed request offers no rate;
   no other source stands in. */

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

export interface PreciseFeeRates {
  high: { rate: number };
  standard: { rate: number };
  low: { rate: number };
}

/** Throws where the wallet asks no bitcoin API: the network then offers no rate. */
export function preciseFeesUrl(bitcoinNetwork: BitcoinNetwork, bitcoinUrl: string): string {
  const api = bitcoinApiUrl({ bitcoinNetwork, bitcoinUrl });
  if (api === null) throw new NoServerError('bitcoin-api', bitcoinNetwork);
  return `${api}/v1/fees/precise`;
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
