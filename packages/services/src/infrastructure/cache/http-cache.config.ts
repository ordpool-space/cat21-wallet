import { daysInMs, hoursInMs, minutesInMs, secondsInMs, weeksInMs } from '@leather.io/utils';

import { HttpCacheOptions } from './http-cache.service';

export type HttpCacheKey =
  // BnsV2Client
  | 'bns-v2-api-name'
  | 'bns-v2-api-address-names'
  | 'bns-v2-api-zone-file-raw'
  | 'bns-v2-sdk-primary-name'

  // GammaApiClient
  | 'gamma-api-get-stacks-nft'
  | 'gamma-api-get-stacks-collection'

  // HiroStacksApiClient
  | 'hiro-stacks-get-address-balances'
  | 'hiro-stacks-get-address-stx-balance'
  | 'hiro-stacks-get-address-ft-balances'
  | 'hiro-stacks-get-address-transactions'
  | 'hiro-stacks-get-transaction-events'
  | 'hiro-stacks-get-address-mempool-transactions'
  | 'hiro-stacks-get-transaction-by-id'
  | 'hiro-stacks-get-nft-metadata'
  | 'hiro-stacks-get-nft-holdings'
  | 'hiro-stacks-call-read-only-function'
  | 'hiro-stacks-get-transfer-fee-rate'
  | 'hiro-stacks-get-transaction-fee-estimate'
  | 'hiro-stacks-get-api-status'

  // MempoolApiClient
  | 'mempool-api-address-utxos'
  | 'mempool-api-address-transactions'
  | 'mempool-api-transaction-by-txid'

  // LeatherApiClient
  | 'leather-api-utxos'
  | 'leather-api-bitcoin-descriptor-transactions'
  | 'leather-api-bitcoin-transaction-by-txid'
  | 'leather-api-usd-exchange-rates'
  | 'leather-api-bitcoin-fee-rates'
  | 'leather-api-native-token-price-list'
  | 'leather-api-native-token-price-map'
  | 'leather-api-native-token-price'
  | 'leather-api-native-token-description'
  | 'leather-api-native-token-history'
  | 'leather-api-sip10-price-list'
  | 'leather-api-sip10-price-map'
  | 'leather-api-sip10-price'
  | 'leather-api-sip10-token-list'
  | 'leather-api-sip10-token-map'
  | 'leather-api-sip10-token'
  | 'leather-api-sip10-token-description'
  | 'leather-api-sip10-token-history'
  | 'leather-api-bitflow-pools-map'
  | 'leather-api-zest-reserve'
  | 'leather-api-granite-market'
  | 'leather-api-stacking-dao-rates'
  | 'leather-api-register-notifications'
  | 'leather-api-swap-dexes'
  | 'leather-api-app-config'
  | 'leather-api-native-analytics-map'
  | 'leather-api-native-analytics'
  | 'leather-api-native-distribution'
  | 'leather-api-sip10-analytics-map'
  | 'leather-api-sip10-analytics'
  | 'leather-api-sip10-distribution'
  | 'leather-api-protocols'
  | 'leather-api-protocol-contracts'

  // BitflowBffApiClient
  | 'bitflow-bff-api-tokens'
  | 'bitflow-bff-api-pairs'
  | 'bitflow-bff-api-quote'

  // BitflowSdkClient
  | 'bitflow-sdk-available-tokens'
  | 'bitflow-sdk-all-possible-token-y'
  | 'bitflow-sdk-get-quote-for-route'

  // AlexSdkClient
  | 'alex-sdk-fetch-swappable-currency'

  // VelarSdkClient
  | 'velar-sdk-get-tokens'
  | 'velar-sdk-get-token-pairs'
  | 'velar-sdk-get-computed-amount'

  // EmilyApiClient
  | 'emily-api-get-sbtc-limits'

  /* HACK -- Cat21: cat21-ord cache keys per ADR-12. cat21-ord is the wallet's
   * sole source of truth for cat data (ADR-9). TTLs picked deliberately:
   * - address-cat21s: short, because new mints land at the user's address
   *   on every block;
   * - cat21: long, because per-cat metadata is essentially immutable once
   *   indexed (genesis tx, sat, content hash never change);
   * - status: short, because the operator hides operational outages behind it. */
  | 'cat21-ord-address-cat21s'
  | 'cat21-ord-cat21'
  | 'cat21-ord-output'
  | 'cat21-ord-status';

export const httpCacheConfig: Record<HttpCacheKey, HttpCacheOptions> = {
  'bns-v2-api-name': { ttl: minutesInMs(2) },
  'bns-v2-api-address-names': { ttl: minutesInMs(2) },
  'bns-v2-api-zone-file-raw': { ttl: minutesInMs(2) },
  'bns-v2-sdk-primary-name': { ttl: minutesInMs(2) },

  'gamma-api-get-stacks-nft': { ttl: weeksInMs(8) },
  'gamma-api-get-stacks-collection': { ttl: weeksInMs(8) },

  'hiro-stacks-get-address-balances': { ttl: secondsInMs(10) },
  'hiro-stacks-get-address-stx-balance': { ttl: secondsInMs(10) },
  'hiro-stacks-get-address-ft-balances': { ttl: secondsInMs(10) },
  'hiro-stacks-get-address-transactions': { ttl: secondsInMs(10) },
  'hiro-stacks-get-transaction-events': { ttl: secondsInMs(10) },
  'hiro-stacks-get-address-mempool-transactions': { ttl: secondsInMs(10) },
  'hiro-stacks-get-transaction-by-id': { ttl: secondsInMs(10) },
  'hiro-stacks-get-nft-metadata': { ttl: weeksInMs(8) },
  'hiro-stacks-get-nft-holdings': { ttl: secondsInMs(10) },
  'hiro-stacks-call-read-only-function': { ttl: secondsInMs(15) },
  'hiro-stacks-get-transfer-fee-rate': { ttl: secondsInMs(4) },
  'hiro-stacks-get-transaction-fee-estimate': { ttl: secondsInMs(4) },
  'hiro-stacks-get-api-status': { ttl: secondsInMs(10) },

  'mempool-api-address-utxos': { ttl: secondsInMs(5) },
  'mempool-api-address-transactions': { ttl: secondsInMs(5) },
  'mempool-api-transaction-by-txid': { ttl: secondsInMs(5) },

  'leather-api-utxos': { ttl: secondsInMs(10) },
  'leather-api-bitcoin-descriptor-transactions': { ttl: secondsInMs(10) },
  'leather-api-bitcoin-transaction-by-txid': { ttl: secondsInMs(10) },
  'leather-api-usd-exchange-rates': { ttl: daysInMs(1) },
  /* HACK -- Cat21: one cached fee-rate answer per URL serves 60 s, so opening
     fee screens does not ask the API each time. Upstream:
  'leather-api-bitcoin-fee-rates': { ttl: secondsInMs(10) },
  */
  'leather-api-bitcoin-fee-rates': { ttl: secondsInMs(60) },
  'leather-api-native-token-price-list': { ttl: minutesInMs(5) },
  'leather-api-native-token-price-map': { ttl: minutesInMs(5) },
  'leather-api-native-token-price': { ttl: minutesInMs(5) },
  'leather-api-native-token-description': { ttl: daysInMs(1) },
  'leather-api-native-token-history': { ttl: minutesInMs(5) },
  'leather-api-sip10-price-list': { ttl: minutesInMs(5) },
  'leather-api-sip10-price-map': { ttl: minutesInMs(5) },
  'leather-api-sip10-price': { ttl: minutesInMs(5) },
  'leather-api-sip10-token-list': { ttl: daysInMs(1) },
  'leather-api-sip10-token-map': { ttl: daysInMs(1) },
  'leather-api-sip10-token': { ttl: daysInMs(30) },
  'leather-api-sip10-token-description': { ttl: daysInMs(1) },
  'leather-api-sip10-token-history': { ttl: minutesInMs(5) },
  'leather-api-bitflow-pools-map': { ttl: minutesInMs(30) },
  'leather-api-zest-reserve': { ttl: minutesInMs(10) },
  'leather-api-granite-market': { ttl: minutesInMs(10) },
  'leather-api-stacking-dao-rates': { ttl: minutesInMs(10) },
  'leather-api-register-notifications': { ttl: secondsInMs(10) },
  'leather-api-swap-dexes': { ttl: daysInMs(1) },
  'leather-api-app-config': { ttl: daysInMs(1) },
  'leather-api-native-analytics-map': { ttl: minutesInMs(5) },
  'leather-api-native-analytics': { ttl: minutesInMs(5) },
  'leather-api-native-distribution': { ttl: minutesInMs(5) },
  'leather-api-sip10-analytics-map': { ttl: minutesInMs(5) },
  'leather-api-sip10-analytics': { ttl: minutesInMs(5) },
  'leather-api-sip10-distribution': { ttl: minutesInMs(5) },
  'leather-api-protocols': { ttl: daysInMs(1) },
  'leather-api-protocol-contracts': { ttl: daysInMs(1) },

  'bitflow-bff-api-tokens': { ttl: hoursInMs(6) },
  'bitflow-bff-api-pairs': { ttl: hoursInMs(1) },
  'bitflow-bff-api-quote': { ttl: secondsInMs(30) },

  'bitflow-sdk-available-tokens': { ttl: hoursInMs(6) },
  'bitflow-sdk-all-possible-token-y': { ttl: hoursInMs(1) },
  'bitflow-sdk-get-quote-for-route': { ttl: secondsInMs(30) },

  'alex-sdk-fetch-swappable-currency': { ttl: hoursInMs(6) },

  'velar-sdk-get-tokens': { ttl: hoursInMs(6) },
  'velar-sdk-get-token-pairs': { ttl: hoursInMs(1) },
  'velar-sdk-get-computed-amount': { ttl: secondsInMs(30) },

  'emily-api-get-sbtc-limits': { ttl: hoursInMs(12) },

  /* HACK -- Cat21: cat21-ord TTLs per ADR-12. See key declarations above. */
  'cat21-ord-address-cat21s': { ttl: secondsInMs(30) },
  'cat21-ord-cat21': { ttl: hoursInMs(1) },
  'cat21-ord-output': { ttl: secondsInMs(30) },
  'cat21-ord-status': { ttl: secondsInMs(10) },
};
