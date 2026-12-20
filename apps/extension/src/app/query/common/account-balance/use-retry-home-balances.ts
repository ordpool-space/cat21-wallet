import { hashKey, useIsFetching, useQueryClient } from '@tanstack/react-query';

import {
  createAccountAvailableBalanceQueryKey,
  createAccountTotalBalanceQueryKey,
  createBtcBalanceQueryKey,
} from '@leather.io/queries';

import { useUserSettings } from '@app/hooks/use-user-settings';
import { forgetAddressScanFrontiers } from '@app/query/bitcoin/address-scan';
import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { useCurrentAccountId } from '@app/store/accounts/account';

/* HACK -- Cat21: "Try again" for the balances Home shows. */

interface BalanceRetry {
  isRetrying: boolean;
  retry(): void;
}

/**
 * Reads the current account's balances on Home again (the total, the
 * available balance and the Bitcoin row), from a full gap scan: they fail and
 * recover together, so one "Try again" reads them all.
 */
export function useRetryHomeBalances(): BalanceRetry {
  const queryClient = useQueryClient();
  const settings = useUserSettings();
  const account = useAccountAddresses(useCurrentAccountId());
  const keys = [
    createAccountTotalBalanceQueryKey({ account }, settings),
    createAccountAvailableBalanceQueryKey({ account }, settings),
    createBtcBalanceQueryKey({ account }, settings),
  ];
  const hashes = new Set(keys.map(key => hashKey(key)));
  const fetching = useIsFetching({ predicate: query => hashes.has(query.queryHash) });
  return {
    isRetrying: fetching > 0,
    retry() {
      forgetAddressScanFrontiers();
      for (const queryKey of keys) void queryClient.refetchQueries({ queryKey, exact: true });
    },
  };
}
