import { inject, injectable } from 'inversify';

import {
  CryptoAssetProtocols,
  FungibleCryptoAsset,
  HistoricalPeriod,
  MarketPriceHistory,
} from '@leather.io/models';

// HACK -- Cat21: ordpool's current and past BTC prices.
import { fetchOrdpoolUsdPriceAt } from '../infrastructure/api/ordpool/ordpool-historical-price';
import { fetchOrdpoolPrices } from '../infrastructure/api/ordpool/ordpool-prices';
import { priceRefreshMs } from '../infrastructure/api/ordpool/price-age';
import type { SettingsService } from '../infrastructure/settings/settings.service';
import { Types } from '../inversify.types';

/* HACK -- Cat21: how far back the day's change looks, in seconds. */
const secondsInDay = 24 * 60 * 60;

/* HACK -- Cat21: how far apart the backend's stored prices lie: it stores one
   per hour (ordpool backend `tasks/price-updater.ts`, the save at
   `cyclePosition === 0`). A day-before price further than this from 24 hours
   before the current one comes from a gap in the stored prices. */
const priceRecordingIntervalSeconds = 60 * 60;

/**
 * HACK -- Cat21: the BTC price change in percent between the current price
 * and the price ordpool recorded at or before 24 hours before it, both in
 * USD. The window is set by the backend's own time of the current price, not
 * the device clock. A price that cannot be read, or a day-before price from a
 * gap in the stored prices, rejects, so the change shows as unknown.
 */
async function btcUsdChangeOverDay(signal?: AbortSignal): Promise<number> {
  // Any answer the wallet still shows will do: the change is measured at its time.
  const current = await fetchOrdpoolPrices(priceRefreshMs);
  const dayBefore = await fetchOrdpoolUsdPriceAt(current.time - secondsInDay, signal);
  const span = current.time - dayBefore.time;
  if (Math.abs(span - secondsInDay) > priceRecordingIntervalSeconds) {
    throw new Error(`ordpool historical price: ${span} s before the current price, not a day`);
  }
  return ((current.USD - dayBefore.usd) / dayBefore.usd) * 100;
}

@injectable()
export class MarketHistoryService {
  constructor(@inject(Types.SettingsService) private readonly settingsService: SettingsService) {}

  /* HACK -- Cat21: the BTC change over a day, in USD, comes from ordpool's own
     prices. Every other asset, period and quote currency has no source and
     rejects, so the change shows as unknown. */
  public getPriceChangePercentage(
    asset: FungibleCryptoAsset,
    period: HistoricalPeriod = '1d',
    signal?: AbortSignal
  ): Promise<number> {
    if (
      asset.protocol === CryptoAssetProtocols.nativeBtc &&
      period === '1d' &&
      this.settingsService.getSettings().quoteCurrency === 'USD'
    ) {
      return btcUsdChangeOverDay(signal);
    }
    return Promise.reject(new Error(`No price change for ${asset.symbol} over ${period}`));
  }

  /* HACK -- Cat21: no asset has a price history source; it rejects, so the
     chart shows as unknown. */
  public getPriceHistory(
    asset: FungibleCryptoAsset,
    period: HistoricalPeriod = '1d',
    _signal?: AbortSignal
  ): Promise<MarketPriceHistory> {
    return Promise.reject(new Error(`No price history for ${asset.symbol} over ${period}`));
  }
}
