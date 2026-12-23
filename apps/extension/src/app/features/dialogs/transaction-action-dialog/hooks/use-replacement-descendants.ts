import { useQuery } from '@tanstack/react-query';

import { useLeatherNetwork } from '@app/query/leather-query-provider';

import { type ReplacementDescendants, readUnconfirmedDescendants } from './cat21-rbf-descendants';
import { esploraDescendantPort } from './esplora-descendant-port';

type ReplacementDescendantsState = ReplacementDescendants | { status: 'loading' };

/** The head of the query key of `useReplacementDescendants`. */
export const replacementDescendantsKey = 'cat21-replacement-descendants';

/**
 * The unconfirmed descendants of the transaction the dialog replaces, read
 * fresh each time the dialog opens: what spends a pending transaction changes
 * from one minute to the next.
 */
export function useReplacementDescendants(
  txid: string,
  /** The number of outputs of the transaction being replaced. */
  outputCount: number
): ReplacementDescendantsState {
  const network = useLeatherNetwork();
  const bitcoinUrl = network.chain.bitcoin.bitcoinUrl;
  const query = useQuery({
    queryKey: [replacementDescendantsKey, bitcoinUrl, txid, outputCount],
    queryFn: () => readUnconfirmedDescendants(txid, outputCount, esploraDescendantPort(bitcoinUrl)),
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  return query.data ?? { status: 'loading' };
}
