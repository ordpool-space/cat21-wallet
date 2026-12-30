import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import { QueryCache, QueryClient } from '@tanstack/react-query';
import { persistQueryClient } from '@tanstack/react-query-persist-client';
/* HACK -- Cat21: `isRetryableError` is a module of its own. Upstream:
import { HttpStatusCode, isAxiosError } from 'axios';
*/
import { isAxiosError } from 'axios';
import { BigNumber } from 'bignumber.js';
import superjson from 'superjson';
import { ZodError } from 'zod';

import { PERSISTENCE_CACHE_TIME } from '@leather.io/constants';

import { IS_TEST_ENV } from '@shared/environment';
import { logger } from '@shared/logger';
// HACK -- Cat21: see the storage below.
import { whileOwnWallet } from '@shared/storage/wallet-of-window';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: also read by a send request that could not be built.
import { isRetryableError } from '@app/common/is-retryable-error';

const RETRY_LIMIT = 5;

superjson.registerCustom<BigNumber, string>(
  {
    isApplicable: (v): v is BigNumber => v instanceof BigNumber,
    serialize: v => v.toString(),
    deserialize: v => new BigNumber(v),
  },
  'BigNumber'
);

const storage = {
  getItem: async (key: string) => {
    const storageVal = await chrome.storage.local.get(key);
    return storageVal[key];
  },
  /* HACK -- Cat21: only beside the wallet it was read for. Upstream:
  setItem: (key: string, value: string) => chrome.storage.local.set({ [key]: value }),
  */
  setItem: (key: string, value: string) =>
    whileOwnWallet(() => chrome.storage.local.set({ [key]: value })),
  removeItem: (key: string) => chrome.storage.local.remove([key]),
};

const chromeStorageLocalPersister = createAsyncStoragePersister({
  storage,
  serialize: superjson.stringify,
  deserialize: superjson.parse,
});

function isZodError(error: Error): error is ZodError {
  // `instanceof` check doesn't work when ZodError thrown from within a package
  return error instanceof ZodError || error.name === 'ZodError';
}

/* HACK -- Cat21: in `is-retryable-error.ts`. Upstream:
function isRetryableError(error: Error): boolean {
  if (!isAxiosError(error)) return false;
  if (!error.response) return true;
  const status = error.response.status;

  return (
    status >= 500 ||
    status === HttpStatusCode.RequestTimeout ||
    status === HttpStatusCode.TooManyRequests
  );
}
*/

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError(error, query) {
      if (isAxiosError(error)) {
        const errorReport = {
          statusCode: error.response?.status,
          query: query.queryKey[0],
          hash: query.queryHash,
          error: error.toJSON(),
        };
        analytics.untypedTrack('api_error', errorReport);
      }

      if (isZodError(error)) {
        const zodErrorReport = {
          query: query.queryKey[0],
          hash: query.queryHash,
          error: JSON.stringify(error.issues),
        };
        /* HACK -- Cat21: the hash and the issues can name an address. The stored log keeps the
           name of the query and the codes of the issues, see `log-entry.ts`. Upstream:
        logger.error('schema_fail', zodErrorReport);
        */
        logger.error('schema_fail', zodErrorReport, {
          error: 'ZodError',
          // `isZodError` goes by the name alone, so there may be none.
          issues: error.issues?.map(({ code }) => code),
        });
        // Replace with `formatQueryZodErrors` from `@leather.io/query`
        // Example:
        // `void analytics.track(...formatQueryZodErrors(error, query))`
        analytics.track('schema_fail', zodErrorReport);
      }
    },
  }),
  defaultOptions: {
    queries: {
      gcTime: PERSISTENCE_CACHE_TIME,
      // https://tanstack.com/query/v4/docs/guides/testing#turn-off-retries
      retry(failureCount, error) {
        if (IS_TEST_ENV) return false;
        return isRetryableError(error) && failureCount <= RETRY_LIMIT;
      },
    },
  },
});

// HACK -- Cat21 (audit H4): exclude cat21-ord and address-monitor
// queries from the persisted react-query cache. Without this filter
// the wallet writes a permanent on-disk log of which BTC addresses
// the user has viewed and which cats live there (cache key starts
// with the address). `dehydrateOptions.shouldDehydrateQuery` is the
// single place that keeps them out of the stored cache.
//
// Anything starting with `cat21-ord-` or `http-cat21-ord-` is the
// cat-ownership graph; `bitcoin-address-*` and `mempool-*` carry
// addresses too. Add a key here BEFORE introducing a new query that
// includes any address-shaped value.
//
// A stored cache that holds such a key is not restored, and it is removed at the start.
const CAT21_PRIVACY_LEAK_KEY_PREFIXES = [
  'cat21-ord-',
  'http-cat21-ord-',
  'bitcoin-address-',
  'mempool-tx-',
  'mempool-address-',
  // Its key holds the intent, whose `recipient` is a destination address.
  'cat21-funding-preview',
  // Its key holds the same intent and the outpoints of the account's own coins.
  'cat21-funding-held',
  // Its key holds the bid to accept, with its addresses and the cat's outpoint.
  'cat21-accept-consent-request',
  // Its key holds a cat UTXO's outpoint, its data the cats on it; a stored read
  // would also stand in for the fresh one the next dialog needs.
  'cat21-cat-unit',
  // Its key holds the txid of the account's own pending transaction.
  'cat21-replacement-descendants',
  // Today's booked spend: a stored figure would stand in for the fresh read
  // the caps check and the autoconfirm wait for.
  'cat21-spent-today',
  // The spending limits of every account: a stored answer would stand in for what
  // the service worker reads, and its accounts name the wallet.
  'cat21-agent-limits',
];

function isPrivacyLeakingQueryKey(queryKey: readonly unknown[]): boolean {
  const head = queryKey[0];
  if (typeof head !== 'string') return false;
  return CAT21_PRIVACY_LEAK_KEY_PREFIXES.some(prefix => head.startsWith(prefix));
}

// HACK -- Cat21: the filter on writing cannot reach what is stored already, and the
// library writes only once a query changes.
const persisterWithoutPrivacyLeaks = {
  ...chromeStorageLocalPersister,
  async restoreClient() {
    try {
      const stored = await chromeStorageLocalPersister.restoreClient();
      if (!stored?.clientState.queries.some(query => isPrivacyLeakingQueryKey(query.queryKey)))
        return stored;
    } catch (error) {
      logger.error('The stored query cache cannot be read and is removed', error);
    }
    await chromeStorageLocalPersister.removeClient();
    return undefined;
  },
};

export function persistAndRenderApp(renderApp: () => void) {
  if (!IS_TEST_ENV) {
    void persistQueryClient({
      queryClient,
      // HACK -- Cat21: upstream passes `chromeStorageLocalPersister` itself.
      persister: persisterWithoutPrivacyLeaks,
      buster: VERSION,
      dehydrateOptions: {
        shouldDehydrateQuery: query => !isPrivacyLeakingQueryKey(query.queryKey),
      },
    });
  }
  renderApp();
}
