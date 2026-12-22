import { useCallback } from 'react';

import { type AccountRequest, emptyUtxos, getUtxosService } from '@leather.io/services';

import { forgetAddressScanFrontiers } from '@app/query/bitcoin/address-scan';
import { useAccountRequest } from '@app/services/accounts/use-account-request';
import { toFetchState } from '@app/services/fetch-state';

import { useNativeSegwitAccountRequest } from '../../../services/accounts/use-native-segwit-account-request';
import { useGetAccountUtxosQuery, useKeepAccountUtxos } from './utxos.query';
import { startCoinRead } from './utxos.read-order';

/* HACK -- Cat21: the account's coin set in three states. A set that could not
   be read is `unknown`, never empty: an empty set reads as "no coins", which
   turns a send limit into nothing and lets the taproot check pass. A failed
   later read makes it unknown too: the last set may still list a coin a
   broadcast spent, and a send picking it would replace that broadcast. */
export type CoinSetState =
  | { state: 'loading' }
  | { state: 'unknown'; errorMessage: string; isRetrying: boolean; retry(): void }
  | { state: 'known' };

function useUtxos(request: AccountRequest) {
  const query = useGetAccountUtxosQuery(request);
  const keepAccountUtxos = useKeepAccountUtxos(request);
  const utxos = toFetchState(query);
  const coinState = readCoinSetState(query, utxos);

  const refetchUtxos = useCallback(async () => {
    /* HACK -- Cat21: the address scan keeps no HTTP cache, so a refetch asks
       the network again. Upstream:
    await Promise.all([
      getHttpCacheService().clear('leather-api-utxos'),
      getHttpCacheService().clear('leather-api-bitcoin-descriptor-transactions'),
    ]);
    */
    await query.refetch();
  }, [query]);

  /* HACK -- Cat21: the set as the network has it now, for a funding pick. The
     service is asked directly, not through `query.refetch()`: a refetch
     running at the same time (the preview's) would cancel this one and hand
     back the old data. The query keeps what was read, for the screens. A
     failed read rejects, named, instead of handing back a stale or empty
     set. */
  const readFreshUtxos = useCallback(async () => {
    const start = startCoinRead();
    const fresh = await getUtxosService()
      .getAccountUtxos(request)
      .catch((err: unknown) => {
        throw new Error(`funding-read-failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    await keepAccountUtxos(fresh, start);
    return fresh;
  }, [keepAccountUtxos, request]);

  return {
    // HACK -- Cat21: loading, unknown (with the reason) or known; see `CoinSetState`.
    coinState,
    isLoading: utxos.state !== 'success',
    /* HACK -- Cat21: a failed read, which `isLoading` alone reports as loading
       for good; the cat21 confirm dialog shows it as an error. */
    isError: query.isError,
    /* HACK -- Cat21: when the set was last read, so a later good read ends an
       earlier failed one. */
    readAt: query.dataUpdatedAt,
    utxos: utxos.value ?? emptyUtxos,
    refetchUtxos,
    readFreshUtxos,
  };
}

// HACK -- Cat21: the `CoinSetState` of the account's coin query.
function readCoinSetState(
  query: ReturnType<typeof useGetAccountUtxosQuery>,
  utxos: ReturnType<typeof toFetchState>
): CoinSetState {
  if (utxos.state === 'success') return { state: 'known' };
  if (utxos.state === 'loading') return { state: 'loading' };
  return {
    state: 'unknown',
    errorMessage: utxos.state === 'error' ? utxos.errorMessage : '',
    isRetrying: query.isFetching,
    // "Try again" runs a full gap scan, not only the known addresses.
    retry() {
      forgetAddressScanFrontiers();
      void query.refetch();
    },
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
