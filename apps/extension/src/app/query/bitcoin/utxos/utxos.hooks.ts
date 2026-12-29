import { useCallback } from 'react';

import { type AccountRequest, emptyUtxos } from '@leather.io/services';

import { keptFailure } from '@app/common/hooks/use-kept-failures';
import { retryFailedBtcReads } from '@app/query/common/account-balance/retry-failed-btc-reads';
import { useAccountRequest } from '@app/services/accounts/use-account-request';
import { isFirstReadRunning, toFetchState } from '@app/services/fetch-state';

import { useNativeSegwitAccountRequest } from '../../../services/accounts/use-native-segwit-account-request';
import { type AccountCoins, readAccountCoins } from './account-coins';
import { useGetAccountUtxosQuery } from './utxos.query';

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
  // HACK -- Cat21: also why it failed last. Upstream: const query = useGetAccountUtxosQuery(request);
  const { query, lastFailure } = useGetAccountUtxosQuery(request);
  /* HACK -- Cat21: a set that could not be read stays unknown, with its reason,
     while it is read again. Upstream:
  const utxos = toFetchState(query);
  */
  const failure = keptFailure(query, lastFailure);
  const utxos = toFetchState(
    failure
      ? { isLoading: false, isError: true, error: failure }
      : { data: query.data, isLoading: isFirstReadRunning(query), isError: false, error: null }
  );
  const coinState = readCoinSetState(query, utxos);
  const coins: AccountCoins = utxos.value ?? emptyUtxos;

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

  /* HACK -- Cat21: the read a waiting window repeats: it joins one that runs
     already. */
  const readAgain = useCallback(() => query.refetch({ cancelRefetch: false }), [query]);

  /* HACK -- Cat21: the set as the network has it now, for a funding pick. The
     service is asked directly, not through `query.refetch()`: a refetch
     running at the same time (the preview's) would cancel this one and hand
     back the old data. The query is refreshed after, for the screens. A
     failed read rejects, named, instead of handing back a stale or empty
     set. */
  const readFreshUtxos = useCallback(async () => {
    const fresh = await readAccountCoins(request).catch((err: unknown) => {
      throw new Error(`funding-read-failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    void query.refetch();
    return fresh;
  }, [query, request]);

  return {
    // HACK -- Cat21: loading, unknown (with the reason) or known; see `CoinSetState`.
    coinState,
    isLoading: utxos.state !== 'success',
    /* HACK -- Cat21: a failed read, which `isLoading` alone reports as loading
       for good; the cat21 confirm dialog shows it as an error. */
    isError: failure != null,
    // HACK -- Cat21: the set is read, the first time or again.
    isReading: query.isFetching,
    utxos: coins,
    refetchUtxos,
    readAgain,
    readFreshUtxos,
  };
}

// HACK -- Cat21: the `CoinSetState` of the account's coin query.
function readCoinSetState(
  query: ReturnType<typeof useGetAccountUtxosQuery>['query'],
  utxos: ReturnType<typeof toFetchState>
): CoinSetState {
  if (utxos.state === 'success') return { state: 'known' };
  if (utxos.state === 'loading') return { state: 'loading' };
  return {
    state: 'unknown',
    errorMessage: utxos.state === 'error' ? utxos.errorMessage : '',
    isRetrying: query.isFetching,
    retry: () => retryFailedBtcReads(query),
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
