import { inject, injectable } from 'inversify';

import {
  CryptoAssetProtocols,
  FungibleCryptoAsset,
  HistoricalPeriod,
  MarketPriceHistory,
} from '@leather.io/models';
import { assertUnreachable, quoteCurrencyAmountToBase } from '@leather.io/utils';

import {
  LeatherApiClient,
  LeatherApiTokenPriceHistory,
} from '../infrastructure/api/leather/leather-api.client';
// HACK -- Cat21: ordpool's current and past BTC prices.
import { fetchOrdpoolUsdPriceAt } from '../infrastructure/api/ordpool/ordpool-historical-price';
import { fetchOrdpoolPrices } from '../infrastructure/api/ordpool/ordpool-prices';
import type { SettingsService } from '../infrastructure/settings/settings.service';
import { Types } from '../inversify.types';
import { MarketDataService } from './market-data.service';
import { convertApiPriceSnapshots } from './market-history.utils';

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
  const current = await fetchOrdpoolPrices();
  const dayBefore = await fetchOrdpoolUsdPriceAt(current.time - secondsInDay, signal);
  const span = current.time - dayBefore.time;
  if (Math.abs(span - secondsInDay) > priceRecordingIntervalSeconds) {
    throw new Error(`ordpool historical price: ${span} s before the current price, not a day`);
  }
  return ((current.USD - dayBefore.usd) / dayBefore.usd) * 100;
}

@injectable()
export class MarketHistoryService {
  constructor(
    private readonly leatherApiClient: LeatherApiClient,
    @inject(Types.SettingsService) private readonly settingsService: SettingsService,
    private readonly marketDataService: MarketDataService
  ) {}

  public async getPriceChangePercentage(
    asset: FungibleCryptoAsset,
    period: HistoricalPeriod = '1d',
    signal?: AbortSignal
  ): Promise<number> {
    /* HACK -- Cat21: the BTC change over a day, in USD, comes from ordpool's
       own prices; every other asset, period and quote currency from
       Leather's price history as upstream. */
    if (
      asset.protocol === CryptoAssetProtocols.nativeBtc &&
      period === '1d' &&
      this.settingsService.getSettings().quoteCurrency === 'USD'
    ) {
      return btcUsdChangeOverDay(signal);
    }
    const history = await this.getPriceHistory(asset, period, signal);
    return history.changePercentage;
  }

  public async getPriceHistory(
    asset: FungibleCryptoAsset,
    period: HistoricalPeriod = '1d',
    signal?: AbortSignal
  ): Promise<MarketPriceHistory> {
    const { changePercentage, snapshots } = await this.fetchLeatherApiTokenPriceHistory(
      asset,
      period,
      signal
    );
    const prices = convertApiPriceSnapshots(snapshots);
    if (this.settingsService.getSettings().quoteCurrency !== 'USD') {
      // convert USD prices to quote currency
      const usdExchangeRate = await this.marketDataService.getUsdExchangeRate(
        this.settingsService.getSettings().quoteCurrency,
        signal
      );
      return {
        period,
        changePercentage: changePercentage ?? 0,
        prices: prices.map(s => ({
          price: quoteCurrencyAmountToBase(s.price, usdExchangeRate, asset.decimals),
          timestamp: s.timestamp,
        })),
      };
    } else {
      return {
        period,
        prices,
        changePercentage: changePercentage ?? 0,
      };
    }
  }

  private async fetchLeatherApiTokenPriceHistory(
    asset: FungibleCryptoAsset,
    period: HistoricalPeriod,
    signal?: AbortSignal
  ): Promise<LeatherApiTokenPriceHistory> {
    switch (asset.protocol) {
      case CryptoAssetProtocols.nativeBtc:
      case CryptoAssetProtocols.nativeStx:
        return this.leatherApiClient.fetchNativeTokenHistory(asset.symbol, period, { signal });
      case CryptoAssetProtocols.sip10:
        return this.leatherApiClient.fetchSip10TokenHistory(asset.contractId, period, { signal });
      default:
        return assertUnreachable(asset);
    }
  }
}
