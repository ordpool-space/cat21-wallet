import { describe, expect, it } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';
import {
  type SettingsService,
  getCat21OrdApiClient,
  getServicesContainer,
} from '@leather.io/services';

import { initBackgroundServices } from './init-background-services';

describe('initBackgroundServices', () => {
  it('builds the services container, so the agent surface can reach cat21-ord without the popup', () => {
    let network = defaultNetworksKeyedById.mainnet;
    initBackgroundServices(() => network);
    expect(() => getCat21OrdApiClient()).not.toThrow();

    // The container binds settings under this registry symbol (`inversify.types.ts`).
    const settings = getServicesContainer().get<SettingsService>(Symbol.for('SettingsService'));
    expect(settings.getSettings().network).toBe(defaultNetworksKeyedById.mainnet);
    network = defaultNetworksKeyedById.signet;
    expect(settings.getSettings().network).toBe(defaultNetworksKeyedById.signet);
  });
});
