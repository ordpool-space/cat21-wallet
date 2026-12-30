import type { NetworkConfiguration } from '@leather.io/models';
import {
  type HttpCacheOptions,
  HttpCacheService,
  type SettingsService,
  type UserSettings,
  initServicesContainer,
} from '@leather.io/services';

import { servicesEnvironment } from '@shared/services-environment';

/**
 * No HTTP cache in the service worker: each agent call reads fresh. The
 * popup's cache is its react-query client, which does not exist here.
 */
class BackgroundHttpCacheService extends HttpCacheService {
  fetchWithCacheInternal<T>(
    _key: unknown[],
    fetchFn: () => Promise<T>,
    _options?: HttpCacheOptions
  ): Promise<T> {
    return fetchFn();
  }

  clearInternal(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Builds the services container in the service worker, so the agent's reads go
 * through the same services the popup uses (one answer for a person and an
 * agent). Settings come from the stored wallet state: `readNetwork` is the
 * active network configuration as the background reads it; the quote currency
 * is the popup's; asset visibility concerns Stacks tokens only, which are off.
 */
export function initBackgroundServices(readNetwork: () => NetworkConfiguration): void {
  class BackgroundSettingsService implements SettingsService {
    getSettings(): UserSettings {
      return { quoteCurrency: 'USD', network: readNetwork(), assetVisibility: {} };
    }
  }
  initServicesContainer({
    env: servicesEnvironment(),
    cacheService: BackgroundHttpCacheService,
    settingsService: BackgroundSettingsService,
  });
}
