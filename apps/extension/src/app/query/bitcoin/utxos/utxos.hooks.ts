import { useCallback } from 'react';

import {
  type AccountRequest,
  emptyUtxos,
  getHttpCacheService,
  getUtxosService,
} from '@leather.io/services';

import { useAccountRequest } from '@app/services/accounts/use-account-request';
import { toFetchState } from '@app/services/fetch-state';

import { useNativeSegwitAccountRequest } from '../../../services/accounts/use-native-segwit-account-request';
import { useGetAccountUtxosQuery } from './utxos.query';

/* HACK -- Cat21: the cached answers the account's coin set is read from,
   dropped before a fresh read: the Leather API's and, on networks without it
   (regtest), the mempool API's. */
async function clearUtxoHttpCaches(): Promise<void> {
  await Promise.all([
    getHttpCacheService().clear('leather-api-utxos'),
    getHttpCacheService().clear('leather-api-bitcoin-descriptor-transactions'),
    getHttpCacheService().clear('mempool-api-address-utxos'),
    getHttpCacheService().clear('mempool-api-address-transactions'),
  ]);
}

function useUtxos(request: AccountRequest) {
  const query = useGetAccountUtxosQuery(request);
  const utxos = toFetchState(query);

  const refetchUtxos = useCallback(async () => {
    /* HACK -- Cat21: the cached answers are dropped by `clearUtxoHttpCaches`,
       which also drops the mempool-API keys. Upstream:
    await Promise.all([
      getHttpCacheService().clear('leather-api-utxos'),
      getHttpCacheService().clear('leather-api-bitcoin-descriptor-transactions'),
    ]);
    */
    await clearUtxoHttpCaches();
    await query.refetch();
  }, [query]);

  /* HACK -- Cat21: the set as the network has it now, for a funding pick. The
     cached answers are dropped and the service is asked directly, not through
     `query.refetch()`: a refetch running at the same time (the preview's)
     would cancel this one and hand back the old data. The query is refreshed
     after, for the screens. A failed read rejects, named, instead of handing
     back a stale or empty set. */
  const readFreshUtxos = useCallback(async () => {
    await clearUtxoHttpCaches();
    const fresh = await getUtxosService()
      .getAccountUtxos(request)
      .catch((err: unknown) => {
        throw new Error(`funding-read-failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    void query.refetch();
    return fresh;
  }, [query, request]);

  return {
    isLoading: utxos.state !== 'success',
    /* HACK -- Cat21: a failed read, which `isLoading` alone reports as loading
       for good; the cat21 confirm dialog shows it as an error. */
    isError: query.isError,
    utxos: utxos.value ?? emptyUtxos,
    refetchUtxos,
    readFreshUtxos,
  };
}

export function useCurrentNativeSegwitUtxos() {
  const accountRequest = useNativeSegwitAccountRequest();
  return useUtxos(accountRequest);
}

export function useCurrentUtxos() {
  const accountRequest = useAccountRequest();
  return useUtxos(accountRequest);
}
