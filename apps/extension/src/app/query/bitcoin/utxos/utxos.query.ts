import { type QueryFunctionContext, useQuery, useQueryClient } from '@tanstack/react-query';

import { type AccountRequest, type UtxoTotals, getUtxosService } from '@leather.io/services';
import { minutesInMs, secondsInMs } from '@leather.io/utils';

import { useCurrentNetworkState } from '@app/store/networks/networks.hooks';

/* HACK -- Cat21: the key head lives in its own module, read by "Try again". */
import { accountUtxosQueryKeyHead } from './utxos.query-key';

const queryOptions = {
  staleTime: secondsInMs(10),
  gcTime: minutesInMs(5),
  refetchOnWindowFocus: false,
  refetchOnMount: true,
};

/* HACK -- Cat21: the account's query key, shared by the query and
   `useKeepAccountUtxos`. */
function useAccountUtxosQueryKey(request: AccountRequest) {
  const network = useCurrentNetworkState();
  return [
    /* HACK -- Cat21: the head from utxos.query-key.ts. Upstream:
    'utxos-service-get-account-utxos',
    */
    accountUtxosQueryKeyHead,
    network.id,
    request.account.id.fingerprint,
    request.account.id.accountIndex,
    request.exclusions,
  ];
}

export function useGetAccountUtxosQuery(request: AccountRequest) {
  const queryKey = useAccountUtxosQueryKey(request);
  return useQuery({
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext) =>
      getUtxosService().getAccountUtxos(request, signal),
    ...queryOptions,
  });
}

/* HACK -- Cat21: puts coins read outside the query (`readFreshUtxos`) into it,
   so the screens show them without a second read; a failed read the query holds
   is over with it. */
export function useKeepAccountUtxos(request: AccountRequest) {
  const queryClient = useQueryClient();
  const queryKey = useAccountUtxosQueryKey(request);
  return function keepAccountUtxos(utxos: UtxoTotals) {
    queryClient.setQueryData(queryKey, utxos);
  };
}
