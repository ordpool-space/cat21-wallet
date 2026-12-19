import type { QueryFunctionContext } from '@tanstack/react-query';

/* HACK -- Cat21: the bitcoin fee rates come from `OrdpoolFeeRatesClient`
   (ordpool on mainnet, the public test APIs elsewhere), not the Leather API. */
import { type UserSettings, getOrdpoolFeeRatesClient } from '@leather.io/services';
import { minutesInMs } from '@leather.io/utils';

import { createServiceQueryKey } from '../shared/query-key.factory';

export function createBitcoinFeeRatesQueryKey(settings: UserSettings) {
  return createServiceQueryKey('ordpool-fee-rates--bitcoin-fee-rates', [], settings);
}

export function createBitcoinFeeRatesQueryConfig(settings: UserSettings) {
  return {
    queryKey: createBitcoinFeeRatesQueryKey(settings),
    queryFn: ({ signal }: QueryFunctionContext) =>
      getOrdpoolFeeRatesClient().fetchBitcoinFeeRates({ signal }),
    refetchInterval: minutesInMs(2),
    refetchOnWindowFocus: false,
    refetchOnMount: true,
  };
}
