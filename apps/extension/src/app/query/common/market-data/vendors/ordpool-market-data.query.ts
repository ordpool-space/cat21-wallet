import { useEffect, useReducer } from 'react';

import { type Query, useQuery } from '@tanstack/react-query';

import { CryptoCurrency } from '@leather.io/models';
import {
  type OrdpoolPrices,
  fetchOrdpoolPrices,
  isPriceCurrent,
  msUntilNextPriceRead,
  msUntilPriceExpires,
  priceRefreshMs,
} from '@leather.io/services';

import { hasDollarValue } from '@shared/dollar-value';

import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

/** The USD price from a prices answer, in the shape the market-data average reads. */
export function selectOrdpoolUsdPrice(prices: OrdpoolPrices): number {
  return prices.USD;
}

type PricesQuery = Query<OrdpoolPrices, Error, OrdpoolPrices, string[]>;

function msUntilNextRead({ state }: PricesQuery): number {
  const failedAt = state.status === 'error' ? state.errorUpdatedAt : null;
  return msUntilNextPriceRead({ answeredAt: state.dataUpdatedAt, failedAt }, Date.now());
}

/* When an open window asks (the times are in @leather.io/services,
   price-age.ts): with no price at once, then every ten minutes while it is
   visible, once when it becomes visible again, and one minute after a read that
   failed. A failed read is repeated by that minute alone, not on top of it. */
const priceQuerySchedule = {
  staleTime: priceRefreshMs,
  retry: false,
  retryOnMount: false,
  refetchOnReconnect: false,
  refetchOnMount: (query: PricesQuery) => (msUntilNextRead(query) === 0 ? 'always' : false),
  refetchOnWindowFocus: (query: PricesQuery) =>
    query.state.status === 'error' && msUntilNextRead(query) > 0 ? false : 'always',
  // At least a second, so that a read due in a hidden window does not spin.
  refetchInterval: (query: PricesQuery) =>
    query.state.fetchStatus === 'idle' ? Math.max(1000, msUntilNextRead(query)) : false,
} as const;

/** The prices while they count, and none from the moment they are too old. */
function usePricesWhileCurrent(prices: OrdpoolPrices | undefined): OrdpoolPrices | undefined {
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!prices) return;
    const timeout = setTimeout(renderAgain, msUntilPriceExpires(prices, Date.now()));
    return () => clearTimeout(timeout);
  }, [prices]);
  return prices && isPriceCurrent(prices, Date.now()) ? prices : undefined;
}

/** False on a network whose coins have no value in dollars; there is then no price to miss. */
export function useHasDollarValue(): boolean {
  return hasDollarValue(useCurrentNetwork().chain.bitcoin.mode);
}

/**
 * The BTC price every screen shows fiat values with: ordpool's
 * (`fetchOrdpoolPrices`). Only BTC has a price there, and only on a network
 * whose coins have a value in dollars. Without a price no fiat value is shown,
 * and nothing else waits for it.
 */
export function useOrdpoolMarketDataQuery(currency: CryptoCurrency) {
  const isOnPricedNetwork = useHasDollarValue();
  const hasPrice = currency === 'BTC' && isOnPricedNetwork;
  const { data, fetchStatus } = useQuery({
    queryFn: () => fetchOrdpoolPrices(),
    // Keyed per currency: only BTC has a price there, and another currency
    // must never read the cached BTC answer.
    queryKey: ['ordpool-prices', currency],
    enabled: hasPrice,
    ...priceQuerySchedule,
  });
  const prices = usePricesWhileCurrent(data);
  return { data: hasPrice ? prices : undefined, fetchStatus };
}
