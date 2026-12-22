import { useEffect, useState } from 'react';

import type { Query, UseQueryResult } from '@tanstack/react-query';

import { minutesInMs, secondsInMs } from '@leather.io/utils';

import { type BitcoinFeeRatesData, useBitcoinFeeRates } from './bitcoin-fee-rates.hooks';

/** How old fee rates may be to price a send, from the answer that brought them. */
const MAX_FEE_RATES_AGE = minutesInMs(10);
/** How often the rates are asked for while there are none to price a send. */
const FEE_RATES_RETRY = secondsInMs(15);
/** How often an open screen asks for them otherwise. */
const FEE_RATES_REFRESH = minutesInMs(2);

/** Rates of a moment that lies ahead (the clock was set back) have no known age. */
function isCurrent(answeredAt: number): boolean {
  const age = Date.now() - answeredAt;
  return age >= 0 && age <= MAX_FEE_RATES_AGE;
}

type FeeRatesQuery = Query<BitcoinFeeRatesData>;

/**
 * The time to the next request. Every answer or failure starts it anew for all
 * parts of the screen that read the rates, so they ask together and the query
 * makes one request of it.
 */
function nextRequestIn({ state }: FeeRatesQuery): number {
  return isCurrent(state.dataUpdatedAt) ? FEE_RATES_REFRESH : FEE_RATES_RETRY;
}

interface CurrentFeeRates {
  /** The rates, or undefined while none are loaded or the loaded ones are too old. */
  rates: BitcoinFeeRatesData | undefined;
  /** The last rates loaded, of any age: for what was already chosen, never for a new choice. */
  lastRates: BitcoinFeeRatesData | undefined;
  isLoading: boolean;
  /** Asking failed since the screen opened, and there are no rates to price a send with. */
  isUnknown: boolean;
}

type FeeRatesRead = Pick<
  UseQueryResult<BitcoinFeeRatesData>,
  'data' | 'dataUpdatedAt' | 'isError' | 'isFetchedAfterMount' | 'fetchStatus'
>;

/** What a read of the fee rates says for a send being priced now. */
function currentFeeRates(read: FeeRatesRead): CurrentFeeRates {
  const rates = read.data && isCurrent(read.dataUpdatedAt) ? read.data : undefined;
  const isUnknown =
    rates == null && read.isFetchedAfterMount && (read.isError || read.data == null);
  return {
    rates,
    lastRates: read.data,
    isLoading: rates == null && !isUnknown && read.fetchStatus !== 'idle',
    isUnknown,
  };
}

/**
 * The fee rates a plain send is priced with. Without current ones it asks again
 * by itself until they arrive.
 */
export function useCurrentFeeRates({ enabled }: { enabled: boolean }): CurrentFeeRates {
  const read = useBitcoinFeeRates({
    enabled,
    // The retry is the interval: one request each time, no series behind it.
    retry: false,
    refetchInterval: nextRequestIn,
    refetchOnMount: query => isCurrent(query.state.dataUpdatedAt) || 'always',
  });
  const current = currentFeeRates(read);

  // The screen follows at the moment the rates become too old.
  const [, setExpired] = useState(0);
  const expiresAt = current.rates ? read.dataUpdatedAt + MAX_FEE_RATES_AGE : null;
  useEffect(() => {
    if (expiresAt == null) return;
    const timer = setTimeout(() => setExpired(count => count + 1), expiresAt - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [expiresAt]);

  return current;
}
