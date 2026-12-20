import { type Query, useIsFetching, useQueryClient } from '@tanstack/react-query';

import { accountUtxosQueryKeyHead } from '@app/query/bitcoin/utxos/utxos.query-key';

/* HACK -- Cat21: "Try again" for a BTC amount that is not known because a
   coin could not be checked. */

/** The heads of the query keys that read the account's coins or a BTC balance from them. */
const coinReadKeyHeads = [
  accountUtxosQueryKeyHead,
  'btc-balances-service--',
  'account-balances-service--',
];

function readsCoins(query: Query): boolean {
  const [head] = query.queryKey;
  return typeof head === 'string' && coinReadKeyHeads.some(prefix => head.startsWith(prefix));
}

/**
 * Reads every shown BTC balance and coin set again, so the cat probe asks
 * cat21-ord again about each coin it could not check.
 */
export function useRetryBtcReads(): { isRetrying: boolean; retry(): void } {
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: readsCoins });
  return {
    isRetrying: fetching > 0,
    retry() {
      void queryClient.refetchQueries({ predicate: readsCoins, type: 'active' });
    },
  };
}
