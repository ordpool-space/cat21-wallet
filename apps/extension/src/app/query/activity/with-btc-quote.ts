import type { Activity, MarketData } from '@leather.io/models';
import { baseCurrencyAmountInQuote } from '@leather.io/utils';

/* HACK -- Cat21: a BTC entry with its value in dollars at the present price, or
   as it is while no price is known. */
export function withBtcQuote(activity: Activity, btcMarketData: MarketData | null): Activity {
  if (!btcMarketData) return activity;
  if (activity.type !== 'sendAsset' && activity.type !== 'receiveAsset') return activity;
  if (activity.asset.protocol !== 'nativeBtc' || !activity.value) return activity;
  const { crypto } = activity.value;
  return {
    ...activity,
    value: { crypto, quote: baseCurrencyAmountInQuote(crypto, btcMarketData) },
  };
}
