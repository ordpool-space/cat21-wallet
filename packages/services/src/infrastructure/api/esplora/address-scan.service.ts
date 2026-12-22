import { inject, injectable } from 'inversify';

import { type LimiterLane, esploraAddressLimiter } from '@leather.io/utils';

import { Types } from '../../../inversify.types';
import { selectBitcoinApiUrl, selectBitcoinNetworkMode } from '../../settings/settings.selectors';
import type { SettingsService } from '../../settings/settings.service';
import { type DescriptorScan, type ScanFrontier, scanDescriptor } from './address-scan';
import { createEsploraAddressClient } from './esplora-address.client';

/** The highest used address index per chain; -1 for a chain without a used address. */
interface HighestUsedIndices {
  receive: number;
  change: number;
}

/** One scan in flight, the callers waiting for it, and how to end it. */
interface SharedScan {
  promise: Promise<DescriptorScan>;
  controller: AbortController;
  waiters: number;
}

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
 * abort ends its own wait; when no caller waits any more, it ends the scan
 * too, so no request is spent on a read nobody reads. A scan started before
 * `forgetFrontiers` is shared no more after it and does not write its
 * frontier back, so the next scan is a full one.
 *
 * The descriptors `setActiveDescriptors` names (the active account's) read in
 * the limiter's `active` lane, ahead of every other scan's waiting requests.
 */
@injectable()
export class AddressScanService {
  private readonly frontiers = new Map<string, ScanFrontier>();
  private readonly inFlight = new Map<string, SharedScan>();
  private activeDescriptors = new Set<string>();
  private readonly highestUsed = new Map<string, HighestUsedIndices>();
  private generation = 0;

  constructor(@inject(Types.SettingsService) private readonly settingsService: SettingsService) {}

  public scan(descriptor: string, signal?: AbortSignal): Promise<DescriptorScan> {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    const settings = this.settingsService.getSettings();
    const bitcoinUrl = selectBitcoinApiUrl(settings);
    const network = selectBitcoinNetworkMode(settings);
    const key = this.keyOf(descriptor);
    const generation = this.generation;
    const flightKey = `${generation} ${key}`;
    let shared = this.inFlight.get(flightKey);
    if (!shared) {
      const controller = new AbortController();
      const entry: SharedScan = {
        controller,
        waiters: 0,
        promise: scanDescriptor({
          descriptor,
          network,
          client: createEsploraAddressClient({
            bitcoinUrl,
            limiter: esploraAddressLimiter,
            laneOf: () => this.laneOf(descriptor),
          }),
          previous: this.frontiers.get(key),
          signal: controller.signal,
        })
          .then(scan => {
            if (generation === this.generation) this.frontiers.set(key, scan.frontier);
            this.rememberHighestUsed(key, scan.frontier);
            return scan;
          })
          .finally(() => {
            if (this.inFlight.get(flightKey) === entry) this.inFlight.delete(flightKey);
          }),
      };
      this.inFlight.set(flightKey, entry);
      shared = entry;
    }
    return this.waitFor(flightKey, shared, signal);
  }

  /**
   * The highest index any scan in this JS context found used, per chain; -1
   * for none, and before the first scan. It asks nothing and outlives `forgetFrontiers`: an address once
   * seen used stays the account's own.
   */
  public highestUsedIndices(descriptor: string): HighestUsedIndices {
    return this.highestUsed.get(this.keyOf(descriptor)) ?? { receive: -1, change: -1 };
  }

  /** `highestUsedIndices` after the first scan of the descriptor, which it waits for or starts. */
  public async readHighestUsedIndices(descriptor: string): Promise<HighestUsedIndices> {
    if (!this.highestUsed.has(this.keyOf(descriptor))) await this.scan(descriptor);
    return this.highestUsedIndices(descriptor);
  }

  public forgetFrontiers(): void {
    this.generation += 1;
    this.frontiers.clear();
  }

  /** The active account's descriptors: their requests wait in the `active` lane. */
  public setActiveDescriptors(descriptors: string[]): void {
    this.activeDescriptors = new Set(descriptors);
  }

  private keyOf(descriptor: string): string {
    const settings = this.settingsService.getSettings();
    return `${selectBitcoinNetworkMode(settings)} ${selectBitcoinApiUrl(settings)} ${descriptor}`;
  }

  private rememberHighestUsed(key: string, { receive, change }: ScanFrontier): void {
    const before = this.highestUsed.get(key) ?? { receive: -1, change: -1 };
    this.highestUsed.set(key, {
      receive: Math.max(before.receive, ...receive),
      change: Math.max(before.change, ...change),
    });
  }

  private laneOf(descriptor: string): LimiterLane {
    return this.activeDescriptors.has(descriptor) ? 'active' : 'background';
  }

  /**
   * The caller's wait for a shared scan. A caller without a signal waits to
   * the end; one whose signal aborts leaves, and the last caller to leave ends
   * the scan and frees its key for the next caller.
   */
  private waitFor(
    flightKey: string,
    shared: SharedScan,
    signal: AbortSignal | undefined
  ): Promise<DescriptorScan> {
    shared.waiters += 1;
    const inFlight = this.inFlight;
    return new Promise<DescriptorScan>((resolve, reject) => {
      let waiting = true;
      function leave() {
        if (!waiting) return false;
        waiting = false;
        shared.waiters -= 1;
        signal?.removeEventListener('abort', onAbort);
        return true;
      }
      function onAbort() {
        if (!leave()) return;
        reject(abortReason(signal));
        if (shared.waiters > 0) return;
        if (inFlight.get(flightKey) === shared) inFlight.delete(flightKey);
        shared.controller.abort();
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      shared.promise.then(
        scan => {
          if (leave()) resolve(scan);
        },
        (error: unknown) => {
          if (leave()) reject(asError(error));
        }
      );
    });
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function abortReason(signal: AbortSignal | undefined): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error('AbortError');
  error.name = 'AbortError';
  return error;
}
