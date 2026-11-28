import { useCallback } from 'react';

import { type AccountRequest, emptyUtxos, getHttpCacheService } from '@leather.io/services';

import { useAccountRequest } from '@app/services/accounts/use-account-request';
import { toFetchState } from '@app/services/fetch-state';

import { useNativeSegwitAccountRequest } from '../../../services/accounts/use-native-segwit-account-request';
import { useGetAccountUtxosQuery } from './utxos.query';

function useUtxos(request: AccountRequest) {
  const query = useGetAccountUtxosQuery(request);
  const utxos = toFetchState(query);

  const refetchUtxos = useCallback(async () => {
    await Promise.all([
      getHttpCacheService().clear('leather-api-utxos'),
      getHttpCacheService().clear('leather-api-bitcoin-descriptor-transactions'),
      /* HACK -- Cat21: on networks without the Leather API (regtest) the set
         comes from the mempool API, cached under these keys; a refetch has to
         drop them too. */
      getHttpCacheService().clear('mempool-api-address-utxos'),
      getHttpCacheService().clear('mempool-api-address-transactions'),
    ]);
    await query.refetch();
  }, [query]);

  return {
    isLoading: utxos.state !== 'success',
    /* HACK -- Cat21: a failed read, which `isLoading` alone reports as loading
       for good; the cat21 confirm dialog shows it as an error. */
    isError: query.isError,
    utxos: utxos.value ?? emptyUtxos,
    refetchUtxos,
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
