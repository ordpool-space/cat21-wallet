import { type UseQueryOptions, useQuery } from '@tanstack/react-query';

import { type ActivityView, createActivityView } from '@leather.io/features';
/* HACK -- Cat21: also the price. Upstream:
import { type AccountAddresses, type Activity, type CryptoAsset } from '@leather.io/models';
*/
import {
  type AccountAddresses,
  type Activity,
  type CryptoAsset,
  type MarketData,
} from '@leather.io/models';
import { createActivityByAssetQueryConfig, createActivityQueryConfig } from '@leather.io/queries';
// HACK -- Cat21: for the value in dollars.
import { baseCurrencyAmountInQuote, createMoney } from '@leather.io/utils';

import { useUserSettings } from '@app/hooks/use-user-settings';
// HACK -- Cat21: for the value in dollars.
import { useBtcPrice } from '@app/query/common/market-data/market-data.hooks';

/**
 * HACK -- Cat21: a payment in bitcoin with its value at `price`, or in bitcoin alone without one. A value
 * the payment was stored with is never kept: it is of the price at that time.
 */
function withBtcValue(activity: Activity, price: MarketData | null): Activity {
  if (activity.type !== 'sendAsset' && activity.type !== 'receiveAsset') return activity;
  if (activity.asset.protocol !== 'nativeBtc') return activity;
  const crypto = createMoney(activity.amount, 'BTC');
  const value = price ? { crypto, quote: baseCurrencyAmountInQuote(crypto, price) } : { crypto };
  return { ...activity, value };
}

/**
 * HACK -- Cat21: what the lists show of the activity that was read. The history waits for no price:
 * the dollars join it with the price the balances have, without the history being read again.
 */
function useActivityViews() {
  const { network } = useUserSettings();
  const { price } = useBtcPrice();
  return (activity: Activity[]) =>
    activity.map(item => createActivityView(withBtcValue(item, price), network));
}

function useActivityQuery(
  account: AccountAddresses,
  options: Partial<UseQueryOptions<Activity[], Error, ActivityView[]>> = {}
) {
  const settings = useUserSettings();
  const { select, ...rest } = options;
  // HACK -- Cat21: see `useActivityViews`.
  const toViews = useActivityViews();

  return useQuery<Activity[], Error, ActivityView[]>({
    ...createActivityQueryConfig(account, settings),
    ...rest,
    /* HACK -- Cat21: with the dollars of the price that is known now. Upstream:
    select:
      select ?? (activity => activity.map(item => createActivityView(item, settings.network))),
    */
    select: select ?? toViews,
  });
}

export function useActivity(
  account: AccountAddresses,
  options?: Partial<UseQueryOptions<Activity[], Error, ActivityView[]>>
) {
  return useActivityQuery(account, options);
}

export function useActivityByAsset(
  account: AccountAddresses,
  asset: CryptoAsset,
  options: Partial<UseQueryOptions<Activity[], Error, ActivityView[]>> = {}
) {
  const settings = useUserSettings();
  const { select, ...rest } = options;
  // HACK -- Cat21: see `useActivityViews`.
  const toViews = useActivityViews();

  return useQuery<Activity[], Error, ActivityView[]>({
    ...createActivityByAssetQueryConfig(account, asset, settings),
    ...rest,
    /* HACK -- Cat21: with the dollars of the price that is known now. Upstream:
    select:
      select ?? (activity => activity.map(item => createActivityView(item, settings.network))),
    */
    select: select ?? toViews,
  });
}
