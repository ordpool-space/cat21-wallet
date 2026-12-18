/* HACK -- Cat21: a plain send prices its fee options over the coins it may
   spend (`usePlainSendFeeQuotes`, app/features/plain-send-coins/); this hook
   priced them over the account's whole `available` set through the services
   fee quote, and nothing calls it. Upstream:
import { useQuery } from '@tanstack/react-query';

import {
  type BitcoinTransactionFeesParams,
  createBitcoinTransactionFeesQueryConfig,
} from '@leather.io/queries';

import { useUserSettings } from '@app/hooks/use-user-settings';

interface UseBitcoinTransactionFeesArgs extends BitcoinTransactionFeesParams {
  enabled?: boolean;
}

export function useBitcoinTransactionFees({
  account,
  recipients,
  isMaxSpend,
  enabled = true,
}: UseBitcoinTransactionFeesArgs) {
  const settings = useUserSettings();
  return useQuery({
    ...createBitcoinTransactionFeesQueryConfig({ account, recipients, isMaxSpend }, settings),
    enabled,
  });
}
*/
