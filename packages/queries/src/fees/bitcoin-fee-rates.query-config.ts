import type { QueryFunctionContext } from '@tanstack/react-query';

/* HACK -- Cat21: the bitcoin fee rates come from `OrdpoolFeeRatesClient`
   (ordpool on mainnet, the public test APIs elsewhere), not the Leather API. */
import { type UserSettings, getOrdpoolFeeRatesClient } from '@leather.io/services';
import { minutesInMs, secondsInMs } from '@leather.io/utils';

import { createServiceQueryKey } from '../shared/query-key.factory';

export function createBitcoinFeeRatesQueryKey(settings: UserSettings) {
  return createServiceQueryKey('ordpool-fee-rates--bitcoin-fee-rates', [], settings);
}

export function createBitcoinFeeRatesQueryConfig(settings: UserSettings) {
  return {
    queryKey: createBitcoinFeeRatesQueryKey(settings),
    queryFn: ({ signal }: QueryFunctionContext) =>
      /* HACK -- Cat21: straight from the API, so the query's own time is the
         moment of the answer. `staleTime` keeps a screen from asking for an
         answer that is under a minute old. */
      getOrdpoolFeeRatesClient().fetchBitcoinFeeRates({ signal, skipCache: true }),
    staleTime: secondsInMs(60),
    refetchInterval: minutesInMs(2),
    refetchOnWindowFocus: false,
    refetchOnMount: true,
  };
}
