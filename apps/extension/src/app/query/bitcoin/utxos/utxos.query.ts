import { type QueryFunctionContext, useQuery } from '@tanstack/react-query';

import { type AccountRequest, getUtxosService } from '@leather.io/services';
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

export function useGetAccountUtxosQuery(request: AccountRequest) {
  const network = useCurrentNetworkState();
  return useQuery({
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryKey: [
      /* HACK -- Cat21: the head from utxos.query-key.ts. Upstream:
      'utxos-service-get-account-utxos',
      */
      accountUtxosQueryKeyHead,
      network.id,
      request.account.id.fingerprint,
      request.account.id.accountIndex,
      request.exclusions,
    ],
    queryFn: ({ signal }: QueryFunctionContext) =>
      getUtxosService().getAccountUtxos(request, signal),
    ...queryOptions,
  });
}
