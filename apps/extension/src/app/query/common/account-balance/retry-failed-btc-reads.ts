import type { Query } from '@tanstack/react-query';

import { queryClient } from '@app/common/persistence';
import { forgetAddressScanFrontiers } from '@app/query/bitcoin/address-scan';

import { readsCoins } from './use-retry-btc-reads';

function hasFailed(query: Query): boolean {
  return query.state.status === 'error' && readsCoins(query);
}

/** Every shown balance and coin set that could not be read. */
const failedReads = { predicate: hasFailed, type: 'active' } as const;

/** Reads what failed again. */
export function readFailedBtcReads(): Promise<void> {
  return queryClient.refetchQueries(failedReads, { cancelRefetch: false });
}

/** The read whose notice has the button. */
interface ShownRead {
  refetch(options: { cancelRefetch: boolean }): Promise<unknown>;
}

/**
 * "Try again" for a balance or a coin set that could not be read. A screen reads
 * the balance, all coins and the payment coins apart, and an outage fails them
 * together, so one press reads every failed one again. They start together, so
 * they share one full scan of the addresses (`AddressScanService.scan`).
 */
export function retryFailedBtcReads(shown: ShownRead): void {
  forgetAddressScanFrontiers();
  void queryClient.refetchQueries(failedReads, { cancelRefetch: false });
  // Joins its own read when that one failed; one that ended with nothing starts here.
  void shown.refetch({ cancelRefetch: false });
}
