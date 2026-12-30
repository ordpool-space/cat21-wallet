import { useIsFetching, useQueryClient } from '@tanstack/react-query';

import { createBtcBalanceWithoutQuoteQueryConfig } from '@leather.io/queries';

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
 * Reads the current account's balance again, from a full gap scan. The total, the
 * available balance and the Bitcoin row on Home all come from this one read.
 */
export function useRetryHomeBalances(): BalanceRetry {
  const queryClient = useQueryClient();
  const settings = useUserSettings();
  const account = useAccountAddresses(useCurrentAccountId());
  const { queryKey } = createBtcBalanceWithoutQuoteQueryConfig({ account }, settings);
  const fetching = useIsFetching({ queryKey, exact: true });
  return {
    isRetrying: fetching > 0,
    retry() {
      forgetAddressScanFrontiers();
      void queryClient.refetchQueries({ queryKey, exact: true });
    },
  };
}
