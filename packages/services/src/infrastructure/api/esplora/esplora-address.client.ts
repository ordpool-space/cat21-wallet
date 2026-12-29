import { z } from 'zod';

import type { LimiterLane, SlidingWindowLimiter } from '@leather.io/utils';

import {
  type MempoolTransaction,
  type MempoolUtxo,
  mempoolTransactionSchema,
  mempoolUtxoSchema,
} from '../mempool/mempool-api.schema';

/**
 * The network's Esplora API, asked about one address per request:
 * `GET {bitcoinUrl}/address/<a>/txs[?after_txid=<txid>]` and
 * `GET {bitcoinUrl}/address/<a>/utxo`. No descriptor, no xpub and no header of
 * our own leaves the wallet; the only query key is `after_txid`.
 *
 * Every request runs through the context's one address limiter, in the lane
 * `laneOf` names when it is queued. A request that does not answer 2xx with
 * the expected shape rejects with an `EsploraReadError` naming the API's
 * origin only, never the address.
 */

/** How long one address request, or one for the price, is waited for. */
export const ADDRESS_REQUEST_TIMEOUT_MS = 25_000;

/** A failed address read; the message names the API's origin and the cause, never the address. */
export class EsploraReadError extends Error {
  constructor(origin: string, cause: string) {
    super(`Bitcoin API (${origin}): ${cause}`);
    this.name = 'EsploraReadError';
  }
}

export interface EsploraAddressClient {
  /** One page of the address's history, newest first; `afterTxid` continues after that tx. */
  fetchTxsPage(
    address: string,
    afterTxid: string | undefined,
    signal: AbortSignal
  ): Promise<MempoolTransaction[]>;
  fetchUtxos(address: string, signal: AbortSignal): Promise<MempoolUtxo[]>;
}

interface EsploraAddressClientArgs {
  bitcoinUrl: string;
  limiter: SlidingWindowLimiter;
  /**
   * The limiter lane of each request, read when the request is queued, so a
   * scan that becomes the active account's moves its later requests ahead.
   */
  laneOf(): LimiterLane;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function httpCause(response: Response): string {
  const status = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
  const retryAfter = response.headers.get('Retry-After');
  return response.status === 429 && retryAfter ? `${status}, retry after ${retryAfter} s` : status;
}

export function createEsploraAddressClient({
  bitcoinUrl,
  limiter,
  laneOf,
}: EsploraAddressClientArgs): EsploraAddressClient {
  const base = bitcoinUrl.replace(/\/+$/u, '');
  const origin = new URL(base).origin;

  async function getJson<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
    return limiter.run(
      async () => {
        const timeout = AbortSignal.timeout(ADDRESS_REQUEST_TIMEOUT_MS);
        let response: Response;
        try {
          response = await fetch(`${base}${path}`, {
            signal: AbortSignal.any([signal, timeout]),
            headers: { Accept: 'application/json' },
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
          });
        } catch (error) {
          if (signal.aborted) throw error;
          if (timeout.aborted) {
            throw new EsploraReadError(origin, `no answer within ${ADDRESS_REQUEST_TIMEOUT_MS} ms`);
          }
          if (isAbortError(error)) throw error;
          throw new EsploraReadError(origin, 'request failed');
        }
        if (!response.ok) throw new EsploraReadError(origin, httpCause(response));
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new EsploraReadError(origin, 'answer is not JSON');
        }
        const parsed = schema.safeParse(body);
        if (!parsed.success) throw new EsploraReadError(origin, 'answer has an unexpected shape');
        return parsed.data;
      },
      signal,
      laneOf()
    );
  }

  return {
    fetchTxsPage(address, afterTxid, signal) {
      const query = afterTxid ? `?after_txid=${encodeURIComponent(afterTxid)}` : '';
      return getJson(
        `/address/${encodeURIComponent(address)}/txs${query}`,
        z.array(mempoolTransactionSchema),
        signal
      );
    },
    fetchUtxos(address, signal) {
      return getJson(
        `/address/${encodeURIComponent(address)}/utxo`,
        z.array(mempoolUtxoSchema),
        signal
      );
    },
  };
}
