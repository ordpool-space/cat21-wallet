import { inject, injectable } from 'inversify';

import { Types } from '../../../inversify.types';
import { HttpCacheService } from '../../cache/http-cache.service';
import { selectBitcoinApiUrl, selectBitcoinNetwork } from '../../settings/settings.selectors';
import type { SettingsService } from '../../settings/settings.service';
import { ApiRequestOptions } from '../types';
import { type PreciseFeeRates, fetchPreciseFeeRates, preciseFeesUrl } from './precise-fee-rates';

/**
 * The bitcoin fee rates the wallet offers: the precise rates of the network's
 * bitcoin API (`precise-fee-rates.ts`). One cached answer per URL serves 60 s
 * (`httpCacheConfig['bitcoin-api-fee-rates']`).
 */
@injectable()
export class OrdpoolFeeRatesClient {
  constructor(
    @inject(Types.CacheService) private readonly cacheService: HttpCacheService,
    @inject(Types.SettingsService) private readonly settingsService: SettingsService
  ) {}

  async fetchBitcoinFeeRates({
    signal,
    skipCache,
  }: ApiRequestOptions = {}): Promise<PreciseFeeRates> {
    const settings = this.settingsService.getSettings();
    const url = preciseFeesUrl(selectBitcoinNetwork(settings), selectBitcoinApiUrl(settings));
    function fetchFn() {
      return fetchPreciseFeeRates(url, signal);
    }
    return skipCache
      ? await fetchFn()
      : await this.cacheService.fetchWithCache(['bitcoin-api-fee-rates', url], fetchFn);
  }
}
