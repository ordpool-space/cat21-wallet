import axios from 'axios';

import { MEMPOOL_BASE_URL } from '@leather.io/constants';
/* HACK -- Cat21: ORDPOOL_API_URL for the mainnet fee rates. */
import { BitcoinTx, ORDPOOL_API_URL } from '@leather.io/models';
/* HACK -- Cat21: every address lookup also runs through the JS context's one
   Esplora address limiter, shared with the services' address scan, so the
   lookups of one context stay within it together. The popup and the service
   worker each have their own limiter. */
import { esploraAddressLimiter } from '@leather.io/utils';

import { UtxoResponseItem } from '../../types/utxo';
import { getBitcoinRatelimiter } from '../bitcoin-rate-limiter';

/* HACK -- Cat21: the part of esplora's `/address/<a>` answer the restore lookup reads. */
interface EsploraAddressStats {
  chain_stats?: { tx_count?: number };
  mempool_stats?: { tx_count?: number };
}

function AddressApi(basePath: string) {
  const rateLimiter = getBitcoinRatelimiter(basePath);
  return {
    async getTransactionsByAddress(address: string, signal?: AbortSignal) {
      const resp = await rateLimiter.add(
        () =>
          esploraAddressLimiter.run(
            () => axios.get<BitcoinTx[]>(`${basePath}/address/${address}/txs`, { signal }),
            signal
          ),
        { signal, throwOnTimeout: true }
      );
      return resp.data;
    },
    /* HACK -- Cat21: an address's transaction count, confirmed plus mempool,
       from the esplora `/address/<a>` stats. The wallet's restore lookup
       counts an account as used when either of its addresses has any history
       (BIP44's gap rule), so an account whose coins have moved on is found. A
       response without both counts throws rather than answer "no history": a
       guessed zero would end the account search there without a word. */
    async getAddressTransactionCount(address: string, signal?: AbortSignal): Promise<number> {
      const resp = await rateLimiter.add(
        () =>
          esploraAddressLimiter.run(
            () => axios.get<EsploraAddressStats>(`${basePath}/address/${address}`, { signal }),
            signal
          ),
        { signal, priority: 1, throwOnTimeout: true }
      );
      const confirmed = resp.data?.chain_stats?.tx_count;
      const pending = resp.data?.mempool_stats?.tx_count;
      if (typeof confirmed !== 'number' || typeof pending !== 'number') {
        throw new Error(`No transaction counts in ${basePath}/address/${address}`);
      }
      return confirmed + pending;
    },
    async getUtxosByAddress(address: string, signal?: AbortSignal): Promise<UtxoResponseItem[]> {
      const resp = await rateLimiter.add(
        () =>
          esploraAddressLimiter.run(
            () => axios.get<UtxoResponseItem[]>(`${basePath}/address/${address}/utxo`, { signal }),
            signal
          ),
        { signal, priority: 1, throwOnTimeout: true }
      );
      return resp.data.sort((a, b) => a.vout - b.vout);
    },
  };
}

interface FeeEstimateEarnApiResponse {
  name: string;
  height: number;
  hash: string;
  time: string;
  latest_url: string;
  previous_hash: string;
  previous_url: string;
  peer_count: number;
  unconfirmed_count: number;
  high_fee_per_kb: number;
  medium_fee_per_kb: number;
  low_fee_per_kb: number;
  last_fork_height: number;
  last_fork_hash: string;
}
interface FeeEstimateMempoolSpaceApiResponse {
  fastestFee: number;
  halfHourFee: number;
  hourFee: number;
  economyFee: number;
  minimumFee: number;
}

export interface FeeResult {
  fast: number;
  medium: number;
  slow: number;
}

function FeeEstimatesApi() {
  return {
    async getFeeEstimatesFromBlockcypherApi(network: 'main' | 'test3'): Promise<FeeResult> {
      // https://www.blockcypher.com/dev/bitcoin/#restful-resources
      const resp = await axios.get<FeeEstimateEarnApiResponse>(
        `https://api.blockcypher.com/v1/btc/${network}`
      );
      const { low_fee_per_kb, medium_fee_per_kb, high_fee_per_kb } = resp.data;
      // These fees are in satoshis per kb
      return {
        slow: low_fee_per_kb / 1000,
        medium: medium_fee_per_kb / 1000,
        fast: high_fee_per_kb / 1000,
      };
    },
    async getFeeEstimatesFromMempoolSpaceApi(
      network: 'main' | 'test3' | 'test4'
    ): Promise<FeeResult> {
      /* HACK -- Cat21: precise rates keep the fraction of every tier;
         `/fees/recommended` rounds each up to a whole sat/vB. Mainnet asks
         ordpool's API, the source ordpool.space reads; ordpool serves mainnet
         only, so the test networks ask mempool. Upstream:
      const networkApi = {
        main: `${MEMPOOL_BASE_URL}/api/v1/fees/recommended`,
        test3: `${MEMPOOL_BASE_URL}/testnet/api/v1/fees/recommended`,
        test4: `${MEMPOOL_BASE_URL}/testnet4/api/v1/fees/recommended`,
        signet: `${MEMPOOL_BASE_URL}/signet/api/v1/fees/recommended`,
      }[network];
      */
      const networkApi = {
        main: `${ORDPOOL_API_URL}/api/v1/fees/precise`,
        test3: `${MEMPOOL_BASE_URL}/testnet/api/v1/fees/precise`,
        test4: `${MEMPOOL_BASE_URL}/testnet4/api/v1/fees/precise`,
        signet: `${MEMPOOL_BASE_URL}/signet/api/v1/fees/precise`,
      }[network];
      const resp = await axios.get<FeeEstimateMempoolSpaceApiResponse>(networkApi);
      const { fastestFee, halfHourFee, hourFee } = resp.data;
      return {
        slow: hourFee,
        medium: halfHourFee,
        fast: fastestFee,
      };
    },
  };
}

function TransactionsApi(basePath: string) {
  return {
    async getBitcoinTransaction(txid: string) {
      const resp = await axios.get(`${basePath}/tx/${txid}`);
      return resp.data;
    },

    async getBitcoinTransactionHex(txid: string) {
      const resp = await axios.get(`${basePath}/tx/${txid}/hex`, {
        responseType: 'text',
      });
      return resp.data;
    },

    async broadcastTransaction(tx: string) {
      // TODO: refactor to use `axios` instead of `fetch`
      // https://github.com/leather-io/extension/issues/4521
      return fetch(`${basePath}/tx`, {
        method: 'POST',
        body: tx,
        headers: {
          'Content-Type': 'text/plain',
        },
      });
    },
  };
}

export interface BitcoinClient {
  networkName: string;
  addressApi: ReturnType<typeof AddressApi>;
  feeEstimatesApi: ReturnType<typeof FeeEstimatesApi>;
  transactionsApi: ReturnType<typeof TransactionsApi>;
}

interface BitcoinClientArgs {
  networkName: string;
  basePath: string;
}

export function bitcoinClient({ networkName, basePath }: BitcoinClientArgs): BitcoinClient {
  return {
    networkName,
    addressApi: AddressApi(basePath),
    feeEstimatesApi: FeeEstimatesApi(),
    transactionsApi: TransactionsApi(basePath),
  };
}
