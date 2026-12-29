import { type QueryFunctionContext, useQuery } from '@tanstack/react-query';

import { type AccountRequest } from '@leather.io/services';
import { minutesInMs, secondsInMs } from '@leather.io/utils';

import { useLastFailure } from '@app/common/hooks/use-last-failure';
import { useCurrentNetworkState } from '@app/store/networks/networks.hooks';

/* HACK -- Cat21: the set without the coins this wallet's transactions hold. */
import { readAccountCoins } from './account-coins';
/* HACK -- Cat21: the key head lives in its own module, read by "Try again". */
import { accountUtxosQueryKeyHead } from './utxos.query-key';

const queryOptions = {
  staleTime: secondsInMs(10),
  gcTime: minutesInMs(5),
  refetchOnWindowFocus: false,
  refetchOnMount: true,
};

export function useGetAccountUtxosQuery(request: AccountRequest) {
  const network = useCurrentNetworkState();
  /* HACK -- Cat21: the key also finds why the set could not be read last. Upstream:
  return useQuery({
    queryKey: [
  */
  const queryKey = [
    /* HACK -- Cat21: the head from utxos.query-key.ts. Upstream:
    'utxos-service-get-account-utxos',
    */
    accountUtxosQueryKeyHead,
    network.id,
    request.account.id.fingerprint,
    request.account.id.accountIndex,
    request.exclusions,
  ];
  const query = useQuery({
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryKey,
    /* HACK -- Cat21: Upstream:
    queryFn: ({ signal }: QueryFunctionContext) =>
      getUtxosService().getAccountUtxos(request, signal),
    */
    queryFn: ({ signal }: QueryFunctionContext) => readAccountCoins(request, signal),
    ...queryOptions,
  });
  const lastFailure = useLastFailure(queryKey, query.error);
  return { ...query, lastFailure };
}
