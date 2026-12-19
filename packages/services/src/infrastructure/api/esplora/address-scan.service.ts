import { inject, injectable } from 'inversify';

import { esploraAddressLimiter } from '@leather.io/utils';

import { Types } from '../../../inversify.types';
import { selectBitcoinApiUrl, selectBitcoinNetworkMode } from '../../settings/settings.selectors';
import type { SettingsService } from '../../settings/settings.service';
import { type DescriptorScan, type ScanFrontier, scanDescriptor } from './address-scan';
import { createEsploraAddressClient } from './esplora-address.client';

/**
 * One address scan per descriptor for this JS context (the popup and the
 * service worker each have their own).
 *
 * The first scan of a descriptor is a full gap scan; later ones refresh from
 * the used indices it found (`address-scan.ts`). `forgetFrontiers` makes the
 * next scan of every descriptor a full one again: the wallet calls it on
 * unlock, on an account switch and on "Try again". The frontier lives in
 * memory only and is never persisted.
 *
 * Callers asking for the same descriptor while a scan runs share it, so the
 * coin read and the history read of one account cost one scan. A caller's
 * abort ends its own wait, not the shared scan. A scan started before
 * `forgetFrontiers` is shared no more after it and does not write its
 * frontier back, so the next scan is a full one.
 */
@injectable()
export class AddressScanService {
  private readonly frontiers = new Map<string, ScanFrontier>();
  private readonly inFlight = new Map<string, Promise<DescriptorScan>>();
  private generation = 0;

  constructor(@inject(Types.SettingsService) private readonly settingsService: SettingsService) {}

  public scan(descriptor: string, signal?: AbortSignal): Promise<DescriptorScan> {
    const settings = this.settingsService.getSettings();
    const bitcoinUrl = selectBitcoinApiUrl(settings);
    const network = selectBitcoinNetworkMode(settings);
    const key = `${network} ${bitcoinUrl} ${descriptor}`;
    const generation = this.generation;
    const flightKey = `${generation} ${key}`;
    let shared = this.inFlight.get(flightKey);
    if (!shared) {
      shared = scanDescriptor({
        descriptor,
        network,
        client: createEsploraAddressClient({ bitcoinUrl, limiter: esploraAddressLimiter }),
        previous: this.frontiers.get(key),
        signal: undefined,
      })
        .then(scan => {
          if (generation === this.generation) this.frontiers.set(key, scan.frontier);
          return scan;
        })
        .finally(() => {
          this.inFlight.delete(flightKey);
        });
      this.inFlight.set(flightKey, shared);
    }
    return waitFor(shared, signal);
  }

  public forgetFrontiers(): void {
    this.generation += 1;
    this.frontiers.clear();
  }
}

function waitFor<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    function onAbort() {
      reject(abortReason(signal));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', onAbort));
  });
}

function abortReason(signal: AbortSignal | undefined): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error('AbortError');
  error.name = 'AbortError';
  return error;
}
