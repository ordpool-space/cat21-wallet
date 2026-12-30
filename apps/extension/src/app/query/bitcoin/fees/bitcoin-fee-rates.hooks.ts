// HACK -- Cat21: `UseQueryOptions` types what a caller sets.
import { type UseQueryOptions, useQuery } from '@tanstack/react-query';

import { createBitcoinFeeRatesQueryConfig } from '@leather.io/queries';

import { useUserSettings } from '@app/hooks/use-user-settings';

/* HACK -- Cat21: exported for `currentFeeRates`. Upstream:
interface BitcoinFeeRatesData {
*/
export interface BitcoinFeeRatesData {
  high: { rate: number };
  standard: { rate: number };
  low: { rate: number };
}

/* HACK -- Cat21: a screen that cannot offer a send yet (its balance or coin
   set unread) asks the network for no fee rates. Upstream:
export function useBitcoinFeeRates() {
*/
type UseBitcoinFeeRatesOptions = Pick<
  UseQueryOptions<BitcoinFeeRatesData>,
  'refetchInterval' | 'refetchOnMount' | 'retry'
> & { enabled: boolean };
export function useBitcoinFeeRates(
  { enabled, ...options }: UseBitcoinFeeRatesOptions = { enabled: true }
) {
  const settings = useUserSettings();
  /* HACK -- Cat21: the query takes `enabled`. Upstream:
  return useQuery<BitcoinFeeRatesData>(createBitcoinFeeRatesQueryConfig(settings));
  */
  return useQuery<BitcoinFeeRatesData>({
    ...createBitcoinFeeRatesQueryConfig(settings),
    ...options,
    enabled,
  });
}
