/* HACK -- Cat21: also the type of a read. Upstream:
import { useQueries } from '@tanstack/react-query';
*/
import { type UseQueryResult, useQueries } from '@tanstack/react-query';

import type { BitcoinTx } from '@leather.io/models';
import { createGetBitcoinTransactionsByAddressQueryOptions } from '@leather.io/query';

import { keptFailure } from '@app/common/hooks/use-kept-failures';
import { useLastFailure } from '@app/common/hooks/use-last-failure';

import { useBitcoinClient } from '../clients/bitcoin-client';

/** @knipignore */
export function createBitcoinTransactionsByAddressListQueries(addresses: string[], client: any) {
  return addresses.map(address =>
    createGetBitcoinTransactionsByAddressQueryOptions({ address, client })
  );
}

export function useGetBitcoinTransactionsByAddressListQuery(addresses: string[]) {
  const client = useBitcoinClient();

  return useQueries({
    queries: createBitcoinTransactionsByAddressListQueries(addresses, client),
  });
}

/**
 * HACK -- Cat21: why the transactions of `address` are not known, also while they are read again,
 * or null when they were read once or are read for the first time.
 */
export function useBitcoinTransactionsFailure(address: string, read: UseQueryResult<BitcoinTx[]>) {
  const client = useBitcoinClient();
  const { queryKey } = createGetBitcoinTransactionsByAddressQueryOptions({ address, client });
  const lastFailure = useLastFailure(queryKey, read.error);
  return read.data ? null : keptFailure(read, lastFailure);
}
